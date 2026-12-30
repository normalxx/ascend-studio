// Run on the selected GPU. Exercise the same ggml-hip translation unit as
// the worker, including repeated launches and the upstream shape fallback.
#include "ggml.h"
#include "ggml-cuda.h"
#include "ggml-backend.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>
#include <random>
#include <stdexcept>
#include <vector>

extern "C" bool ascend_hip_compatible();
extern "C" bool ascend_hip_dispatched();

static void exercise(ggml_backend_t backend, int n, int rows, bool tuned) {
    const auto bytes = 4*ggml_tensor_overhead()+ggml_graph_overhead()+4096;
    std::unique_ptr<ggml_context,decltype(&ggml_free)> context(ggml_init({bytes,nullptr,true}),ggml_free);
    if (!context) throw std::runtime_error("context");
    auto * input = ggml_new_tensor_2d(context.get(),GGML_TYPE_F32,n,rows);
    auto * output = ggml_argmax(context.get(),input);
    auto * graph = ggml_new_graph(context.get());
    ggml_build_forward_expand(graph,output);
    const auto release = ggml_backend_buffer_free;
    std::unique_ptr<ggml_backend_buffer,decltype(release)> memory(
        ggml_backend_alloc_ctx_tensors(context.get(),backend),release);
    if (!memory) throw std::runtime_error("allocation");
    std::vector<float> scores(n*rows);
    std::vector<int32_t> ids(rows);
    std::mt19937 random(3407);
    for (int k=0;k<20;++k) {
        for (auto & x : scores) x=-float(random());
        if (tuned) {
            if (k==0) std::fill(scores.begin(),scores.end(),-INFINITY);
            if (k==1) std::fill(scores.begin(),scores.end(),0);
            if (k==2) scores[17]=scores[512]=scores[n-1]=INFINITY;
            if (k==3) scores[n-1]=1;
            if (k==4) scores[31]=scores[32]=scores[32768]=1;
            if (k==5) scores[0]=scores[n-1]=2;
        } else {
            for (int row=0;row<rows;++row) scores[(row+1)*n-1-k]=1;
        }
        ggml_backend_tensor_set(input,scores.data(),0,scores.size()*sizeof(float));
        if (ggml_backend_graph_compute(backend,graph)!=GGML_STATUS_SUCCESS)
            throw std::runtime_error("GPU computation");
        ggml_backend_tensor_get(output,ids.data(),0,ids.size()*sizeof(int32_t));
        if (ascend_hip_dispatched()!=tuned) throw std::runtime_error("dispatch");
        for (int row=0;row<rows;++row) {
            const auto first=scores.begin()+row*n;
            if (ids[row]!=std::max_element(first,first+n)-first)
                throw std::runtime_error("token mismatch");
        }
    }
}

// Check the entire allocation and both guards of a partial KV reset.
// Unaligned offsets, odd lengths and nonzero fills must also work.
static void exercise_clear(ggml_backend_t backend) {
    constexpr size_t bytes = 17 * 1024 * 1024 + 128;
    const auto size = ggml_tensor_overhead() + 4096;
    std::unique_ptr<ggml_context,decltype(&ggml_free)> context(ggml_init({size,nullptr,true}),ggml_free);
    if (!context) throw std::runtime_error("clear context");
    auto * tensor = ggml_new_tensor_1d(context.get(),GGML_TYPE_I8,bytes);
    const auto release = ggml_backend_buffer_free;
    std::unique_ptr<ggml_backend_buffer,decltype(release)> memory(
        ggml_backend_alloc_ctx_tensors(context.get(),backend),release);
    if (!memory) throw std::runtime_error("clear allocation");
    std::vector<uint8_t> actual(bytes), expected(bytes,93);
    auto check = [&] {
        ggml_backend_tensor_get(tensor,actual.data(),0,bytes);
        if (actual != expected) throw std::runtime_error("clear range mismatch");
    };
    ggml_backend_buffer_clear(memory.get(),93);
    check();
    auto fill = [&](size_t start,size_t n,uint8_t value) {
        ggml_backend_tensor_memset(tensor,value,start,n);
        std::fill_n(expected.begin()+start,n,value);
        check();
    };
    fill(128,bytes-256,0);
    fill(31,8189,37);
    fill(47,4112,0);
    fill(bytes-64,21,0);
    fill(0,bytes,73);
    ggml_backend_buffer_clear(memory.get(),0);
    std::fill(expected.begin(),expected.end(),0);
    check();
}

int main() try {
    if (!ascend_hip_compatible()) throw std::runtime_error("requires one gfx1151 wave32 device");
    std::unique_ptr<ggml_backend,decltype(&ggml_backend_free)> gpu(ggml_backend_cuda_init(0),ggml_backend_free);
    if (!gpu) throw std::runtime_error("GPU");
    exercise_clear(gpu.get());
    exercise(gpu.get(),8192,1,false);
    exercise(gpu.get(),248320,2,false);
    exercise(gpu.get(),248320,1,true);
    std::puts("PASS HIP buffer clears, single row, ties, infinities, reference shapes and repeated launches");
    return 0;
} catch (const std::exception & e) {
    std::fprintf(stderr,"Failed: %s\n",e.what());
    return 1;
}
