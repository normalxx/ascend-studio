#pragma once
#include <stdint.h>

// Pure integer layout. Each tile owns whole output elements of one expert,
// using the original dot product and summation order for every row.
struct ascend_rows {
    int live[128];
    int count;
    int tiles;
    int span;
};

static inline int ascend_plan_rows(struct ascend_rows * plan,
        int64_t rows, int64_t inner, int experts, const int64_t * hits, int threads, int option) {
    if (!plan || !hits || option < 0 || threads < 2 || threads > 64 || rows < 128 || rows > 1048576 ||
        inner < 1 || inner > 1048576 || experts < 2 || experts > 1024) return 0;
    plan->count=0;
    for (int i=0;i<experts;i++) {
        if (!hits[i]) continue;
        // Preserve upstream tiled kernels for batches of eight or more.
        if (hits[i]<0 || hits[i]>=8 || plan->count>=128) return 0;
        plan->live[plan->count++]=i;
    }
    if (plan->count<2) return 0;
    // Aim for a few blocks per core, aligned to the existing 16-row loop.
    int span=option>0 ? option : 256;
    if (span<16 || span>1024 || (span & (span-1))) return 0;
    while (span>16 && (rows+span-1)/span*plan->count < threads*4) span/=2;
    plan->span=span;
    plan->tiles=(int)((rows+span-1)/span);
    return plan->tiles*plan->count;
}

struct ascend_tile {
    int expert;
    int begin;
    int end;
};

static inline struct ascend_tile ascend_row_job(const struct ascend_rows * plan, int job, int rows) {
    const int begin=(job%plan->tiles)*plan->span;
    struct ascend_tile tile;
    tile.expert=plan->live[job/plan->tiles];
    tile.begin=begin;
    tile.end=begin+plan->span<rows ? begin+plan->span : rows;
    return tile;
}
