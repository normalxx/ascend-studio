// Feed the same verified trace that a worker sees, with gaps and
// adversarial edits. The verifier, never the proposal, chooses each token.
#include "../../src/models/native/continuation.hpp"
#include <cassert>
#include <cstdio>
#include <random>
#include <limits>

using Tokens = std::vector<int32_t>;
static int roll(Tokens ids, const Tokens & target, int width, int budget, bool disable = false) {
    ContinuationIndex draft;
    constexpr auto marker = std::numeric_limits<int32_t>::min();
    const auto prompt=ids.size();
    int i=0, keptTotal=0;
    while (i<budget) {
        ids.push_back(target.at(i++));
        const int room=std::min(width,budget-i-1);
        std::array<int32_t,ContinuationIndex::maximum+2> out;
        out.fill(marker);
        const int n=draft.propose(ids,room,out.data()+1);
        assert(n>=0 && n!=1 && n<=std::max(room,0) && n<=draft.maximum);
        assert(out.front()==marker && out.at(n+1)==marker);
        assert(!draft.resets || n==0);
        if(n>8)assert(draft.following && draft.accepted>=6 && draft.trials>=2);
        if (!n) continue;
        for (int k=1; k<=n; ++k)
            assert(std::find(ids.begin(),ids.end(),out[k])!=ids.end());
        int kept=0;
        while (kept<n && out[kept+1]==target.at(i)) {
            ids.push_back(out[++kept]);
            ++i;
        }
        draft.observe(n,kept,int(ids.size()));
        if (disable && kept<n) ++draft.resets;
        keptTotal+=kept;
        assert(draft.accepted==keptTotal && draft.accepted<=draft.proposed);
        assert(draft.hits>=0 && draft.hits<=16);
        assert(draft.source>=0 && draft.source<=draft.prompt);
        assert(draft.output>=0 && draft.output<=int(ids.size()));
    }
    assert(ids.size()==prompt+budget);
    assert(std::equal(ids.begin()+prompt,ids.end(),target.begin()));
    return keptTotal;
}

int main() {
    Tokens p, out;
    for (int k=0; k<30; ++k) {
        p.insert(p.end(),{50,51,52,53,54,55,56,57,k,58,59,60,61});
        out.insert(out.end(),{50,51,52,53,88,89,90,55,56,57,k,58,59,60,61});
    }
    assert(roll(p,out,8,int(out.size()))>int(out.size())/2);
    for(int n:{12,16,24,32})assert(roll(p,out,n,int(out.size()))>int(out.size())/2);
    Tokens unique, copy;
    for (int i=0; i<360; ++i) unique.push_back(100+i);
    copy=unique;
    assert(roll(unique,copy,32,int(copy.size())) > roll(unique,copy,8,int(copy.size())));
    Tokens novel(140,24), intro(3,29);
    assert(roll(intro,novel,32,int(novel.size()))==roll(intro,novel,8,int(novel.size())));
    assert(roll(p,out,1,int(out.size()))==0);
    std::mt19937 random(4831);
    for (int pass=0; pass<280; ++pass) {
        Tokens src,dst;
        const int alphabet=1+int(random()%11);
        const int length=pass%17==0?pass%6:64+int(random()%200);
        for (int j=0; j<length; ++j) src.push_back(int32_t(random()%alphabet));
        for (int j=0; j<2; ++j) {
            for (auto t:src) {
                const auto r=random()%19;
                if (r==0) continue;
                if (r==1) dst.insert(dst.end(),{144,145,146});
                dst.push_back(r==2?123:t);
            }
        }
        dst.insert(dst.end(),32,20);
        const int budget=pass%3==0?int(random()%dst.size()):int(dst.size());
        roll(src,dst,2+pass%7,budget,pass%4==0);
        roll(src,dst,2+pass%31,budget,pass%4==0);
    }
    std::puts("PASS continuation bounds, rejected proposals, edits and exact output");
}
