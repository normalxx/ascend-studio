// Keep the pinned implementation as the reference for all other operations.
#define ggml_cuda_argmax ascend_reference_argmax
#include "argmax.cu"
#undef ggml_cuda_argmax
#include <atomic>
#include <cstdlib>
#include <cstring>

namespace {
constexpr int groups = 128;
constexpr int block = 256;
constexpr int wave = 32;
constexpr int vocabulary = 248320;
struct Pick { float score; int32_t id; };
std::atomic<bool> dispatched{false};

__device__ __forceinline__ Pick better(Pick a, Pick b) {
    return b.score > a.score || (b.score == a.score && b.id < a.id) ? b : a;
}

__device__ __forceinline__ Pick reduce_wave(Pick best) {
#pragma unroll
    for (int i = wave / 2; i; i /= 2) {
        const Pick other{__shfl_xor(best.score, i, wave), __shfl_xor(best.id, i, wave)};
        best = better(best, other);
    }
    return best;
}

// A wave reduces 32 candidates without LDS traffic. One lane per wave
// publishes its winner, then the first wave completes the block.
template<bool final>
__global__ void choose(const float * scores, Pick * partials, int32_t * result) {
    const int tid = threadIdx.x;
    const Pick none{-INFINITY, INT32_MAX};
    Pick best = none;
    if constexpr (final) {
        if (tid < groups) best = partials[tid];
    } else {
        for (int i = blockIdx.x * block + tid; i < vocabulary; i += groups * block)
            best = better(best, {scores[i], i});
    }
    __shared__ Pick winners[block/wave];
    best = reduce_wave(best);
    if (tid % wave == 0) winners[tid / wave] = best;
    __syncthreads();
    if (tid < wave) {
        best = reduce_wave(tid < block/wave ? winners[tid] : none);
        if (tid == 0) {
            if constexpr (final) *result = best.id == INT32_MAX ? 0 : best.id;
            else partials[blockIdx.x] = best;
        }
    }
}
} // namespace

extern "C" bool ascend_hip_dispatched() { return dispatched.load(); }

extern "C" bool ascend_hip_compatible() {
    int count = 0;
    hipDeviceProp_t device{};
    return hipGetDeviceCount(&count) == hipSuccess && count == 1 &&
        hipGetDeviceProperties(&device, 0) == hipSuccess && device.warpSize == wave &&
        std::strncmp(device.gcnArchName, "gfx1151", 7) == 0 &&
        (device.gcnArchName[7] == 0 || device.gcnArchName[7] == ':');
}

void ggml_cuda_argmax(ggml_backend_cuda_context & ctx, ggml_tensor * dst) {
    const ggml_tensor * src = dst->src[0];
    static const bool reference = [] {
        const char * value = std::getenv("ASCEND_HIP_REDUCE");
        return value && std::strcmp(value, "off") == 0;
    }();
    if (reference || src->type != GGML_TYPE_F32 || dst->type != GGML_TYPE_I32 ||
        !ggml_is_contiguous(src) || src->ne[0] != vocabulary || ggml_nrows(src) != 1) {
        return ascend_reference_argmax(ctx, dst);
    }
    ggml_cuda_pool_alloc<Pick> scratch(ctx.pool(), groups);
    const auto stream = ctx.stream();
    choose<false><<<groups,block,0,stream>>>(static_cast<const float *>(src->data), scratch.get(), nullptr);
    choose<true><<<1,block,0,stream>>>(nullptr, scratch.get(), static_cast<int32_t *>(dst->data));
    // Signals use of this path, not a count of HIP graph replays.
    dispatched.store(true);
}
