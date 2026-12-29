#include "../../src/models/native/expert-rows.h"

#include <algorithm>
#include <cassert>
#include <iostream>
#include <numeric>
#include <random>
#include <vector>

static void exercise(int rows, int threads, const std::vector<int64_t>& hits, int span, std::mt19937& random) {
    ascend_rows plan{};
    const int jobs=ascend_plan_rows(&plan,rows,2048,int(hits.size()),hits.data(),threads,span);
    assert(jobs>0 && plan.span>=16 && (plan.span&(plan.span-1))==0);
    assert(plan.span<=(span ? span : 256));
    assert(plan.tiles*plan.count==jobs);
    // The original counter starts at nth. Each worker owns its initial
    // job, then any worker may fetch a remaining job in any order.
    std::vector<int> order(jobs);
    std::iota(order.begin(),order.end(),0);
    std::shuffle(order.begin(),order.end(),random);
    std::vector<std::vector<unsigned char>> seen(hits.size());
    for (const int i:order) {
        const auto tile=ascend_row_job(&plan,i,rows);
        assert(tile.expert>=0 && tile.expert<int(hits.size()) && hits[tile.expert]);
        assert(tile.begin>=0 && tile.begin<tile.end && tile.end<=rows);
        auto& visits=seen[tile.expert];
        if (visits.empty())visits.resize(rows);
        for (int row=tile.begin;row<tile.end;row++)assert(++visits[row]==1);
    }
    for (size_t i=0;i<hits.size();i++) {
        if (!hits[i])assert(seen[i].empty());
        else assert(int(seen[i].size())==rows && std::find(seen[i].begin(),seen[i].end(),0)==seen[i].end());
    }
}

int main() {
    ascend_rows plan{};
    std::vector<int64_t> h(256,0);
    auto count=[&](int span=0, int threads=9, int rows=512){
        return ascend_plan_rows(&plan,rows,2048,int(h.size()),h.data(),threads,span);
    };
    assert(!count());
    h[255]=1;
    assert(!count());
    h[3]=1;
    assert(count() && !count(-1) && !count(48) && !count(3) && !count(2048));
    assert(!count(0,1) && !count(0,65) && !count(0,2,127));
    h[3]=8;
    assert(!count());
    h[3]=-1;
    assert(!count());
    std::fill(h.begin(),h.end(),1);
    assert(!count());
    h.resize(128);
    assert(count());
    std::mt19937 random(29);
    for (int i=0;i<384;i++) {
        h.assign(256,0);
        h[0]=1;h[255]=7;
        for (int j=0;j<i%19;j++)h[random()%256]=1+random()%7;
        const int span=i%8==0 ? 0 : 16<<(i%8-1);
        exercise(128+random()%2019,2+random()%63,h,span,random);
    }
    std::cout << "PASS 384 shuffled MoE layouts, tails, empty experts, guards and no overlap\n";
}
