// The Windows HIP runtime can take seconds to reset a large live KV
// allocation. Keep the upstream buffer hooks, stream and synchronization.
// Limit this substitution to the pinned backend's per-thread fill calls.
#include "ggml-cuda/common.cuh"
#include <algorithm>
#include <cstdint>

namespace {
__global__ void zero_vectors(uint4 * data, size_t count) {
    for (size_t i = size_t(blockIdx.x) * blockDim.x + threadIdx.x; i < count;
         i += size_t(gridDim.x) * blockDim.x) {
        data[i] = make_uint4(0, 0, 0, 0);
    }
}

hipError_t fill_on_device(void * data, int value, size_t bytes, hipStream_t stream) {
    if (stream != hipStreamPerThread || value != 0 || bytes < 4096 ||
        (reinterpret_cast<uintptr_t>(data) % alignof(uint4)) != 0 || bytes % sizeof(uint4) != 0) {
        return hipMemsetAsync(data, value, bytes, stream);
    }
    constexpr unsigned int threads = 256;
    const auto n = bytes / sizeof(uint4);
    const auto blocks = std::min<size_t>(4096, (n + threads - 1) / threads);
    zero_vectors<<<blocks,threads,0,stream>>>(static_cast<uint4 *>(data), n);
    return hipGetLastError();
}
} // namespace

#undef cudaMemsetAsync
#define cudaMemsetAsync fill_on_device
#include "ggml-cuda.cu"
#undef cudaMemsetAsync
