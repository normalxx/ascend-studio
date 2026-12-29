#pragma once
#include "llama.h"
#include <algorithm>
#include <array>
#include <cstdint>
#include <vector>

// A request-local suffix table. Hash collisions only miss an opportunity:
// check the four actual token IDs before offering a continuation. No model
// state or user data survives a request.
struct ContinuationIndex {
    static constexpr int window = 4;
    static constexpr int maximum = 8;
    std::vector<int> last;
    std::vector<int> older;
    int prompt = 0;
    int alignment = 0;
    int candidate = 0;
    int horizon = 0;
    int cursor = window;
    uint16_t recent = 0;
    int hits = 0;
    int trials = 0;
    int proposed = 0;
    int accepted = 0;
    int misses = 0;
    int skip = 0;
    int resets = 0;

    static unsigned key(const std::vector<llama_token> & ids, int end) {
        uint32_t h = 2166136261u;
        for (int i = end-window; i < end; ++i) h = (h ^ uint32_t(ids[i])) * 16777619u;
        return (h ^ (h >> 16)) & 0xffffu;
    }

    int propose(const std::vector<llama_token> & ids, int room, llama_token * dst) {
        const int end = int(ids.size());
        if (end <= window || room < 2 || end < skip || resets) return 0;
        if (last.empty()) { prompt = end-1; last.resize(65536); }
        if (int(older.size()) < end) older.resize(end);
        // Require a run of repeated four-token suffixes. A single accidental
        // phrase in an otherwise original answer cannot trigger a batch.
        auto match = [&](int pos) {
            const int at = last[key(ids,pos)];
            return at && std::equal(ids.begin()+pos-window,ids.begin()+pos,ids.begin()+at-window) ? at : 0;
        };
        while (cursor < end) {
            const bool hit = match(cursor) != 0;
            hits += int(hit) - int(recent >> 15);
            recent = uint16_t((recent << 1) | unsigned(hit));
            auto & head = last[key(ids,cursor)];
            older[cursor] = head;
            head = cursor;
            ++cursor;
        }
        if (hits < 6) return 0;
        // Score anchors against the *generated* suffix only. A short edit can
        // break an exact suffix without changing the alignment of the next
        // tokens. Trust that offset only while most neighbours still match.
        int at = 0, best = 0, probes = 0;
        auto score = [&](int pos) {
            const int span = std::min({end-prompt,pos,48});
            int good = 0;
            for (int i=1; i<=span; ++i) good += ids[end-i] == ids[pos-i];
            return good*3 - span*2;
        };
        if (alignment && end<=horizon && alignment>=2 && score(end-alignment)>=6)
            at = end-alignment;
        if (!at) for (int pos = last[key(ids,end)]; pos && probes < 32; pos = older[pos], ++probes) {
            if (end-pos < 2 || !std::equal(ids.begin()+end-window,ids.end(),ids.begin()+pos-window)) continue;
            int value = 1 + std::max(0, score(pos));
            if (value > best) { best=value; at=pos; }
        }
        if (!at) return 0;
        candidate=end-at;
        const int count = std::min(room,candidate);
        if (count < 2) return 0;
        std::copy_n(ids.data()+at,count,dst);
        // Reuse a substitution only after seeing the same source token
        // between matching neighbours in a previously verified span.
        if (at+count<prompt && end-prompt>=8) {
            const int start=std::max({prompt+1,candidate+1,end-128});
            for (int k=0; k<count; ++k) {
                const int p=at+k;
                for (int j=end-2; j>=start; --j) {
                    const int q=j-candidate;
                    if (ids[p]!=ids[q] || ids[p-1]!=ids[q-1] || ids[p+1]!=ids[q+1]) continue;
                    dst[k]=ids[j];
                    break;
                }
            }
        }
        proposed += count;
        ++trials;
        return count;
    }

    void observe(int n, int kept, int end) {
        accepted += kept;
        if (kept >= 2) {
            alignment=candidate;
            horizon=end+20;
        } else if (candidate == alignment && !kept) {
            horizon=0;
        }
        if (kept*2 >= n) { misses = 0; return; }
        if (++misses >= 2) {
            skip = end + 32;
            misses = 0;
        }
    }
};
