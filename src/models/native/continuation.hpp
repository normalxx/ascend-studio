#pragma once
#include <algorithm>
#include <array>
#include <cstdint>
#include <vector>

// A request-local suffix table. Hash collisions only miss an opportunity:
// check the four actual token IDs before offering a continuation. No model
// state or user data survives a request.
struct ContinuationIndex {
    static constexpr int window = 4;
    static constexpr int maximum = 32;
    // Widen exact continuation without learning larger uncertain edits.
    static constexpr int edit_limit = 8;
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
    int longest = 0;

    // A replacement may use a different number of tokens. Remember only
    // verified offsets, never persist the tokens or copy a previous answer.
    struct Edit { int source=0, output=0, remove=0, insert=0; };
    std::array<Edit,8> edits{};
    std::array<int,maximum+1> next{};
    int seen=0, source=0, output=0;
    bool following=false;

    const Edit * match_edit(const std::vector<int32_t> & ids,int pos) const {
        for (int m=1; m<=std::min(seen,int(edits.size())); ++m) {
            const auto & e=edits[(seen-m)%edits.size()];
            // Verify the entire source span and both adjacent token IDs.
            if (pos>0 && pos+e.remove<prompt &&
                std::equal(ids.begin()+pos-1,ids.begin()+pos+e.remove+1,ids.begin()+e.source-1))
                return &e;
        }
        return nullptr;
    }

    int track(const std::vector<int32_t> & ids, int end) {
        if (!source || source>=prompt) return 0;
        const int gap=end-output;
        if (gap==1 && ids[output]==ids[source]) return source+1;
        const auto * patch=match_edit(ids,source);
        if (patch && gap<=patch->insert &&
            std::equal(ids.begin()+output,ids.end(),ids.begin()+patch->output))
            return gap<patch->insert?-1:source+patch->remove;
        // Resynchronize after a bounded insertion, removal or substitution.
        if (gap>=3 && gap<=edit_limit+3) {
            for (int n=0; n<=edit_limit && source+n+3<=prompt; ++n) {
                if (!std::equal(ids.end()-3,ids.end(),ids.begin()+source+n)) continue;
                if (n && gap>3 && source>0 && ids[output-1]==ids[source-1])
                    edits[seen++ % edits.size()] = {source,output,n,gap-3};
                return source+n+3;
            }
        }
        if (gap<edit_limit+3) return -1;
        source=0;
        return 0;
    }

    static unsigned key(const std::vector<int32_t> & ids, int end) {
        uint32_t h = 2166136261u;
        for (int i = end-window; i < end; ++i) h = (h ^ uint32_t(ids[i])) * 16777619u;
        return (h ^ (h >> 16)) & 0xffffu;
    }

    int propose(const std::vector<int32_t> & ids, int room, int32_t * dst) {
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
        at=track(ids,end);
        if (at<0) return 0;
        following=at>0;
        if (!at && alignment && end<=horizon && alignment>=2 && score(end-alignment)>=6)
            at = end-alignment;
        if (!at) for (int pos = last[key(ids,end)]; pos && probes < 32; pos = older[pos], ++probes) {
            if (end-pos < 2 || !std::equal(ids.begin()+end-window,ids.end(),ids.begin()+pos-window)) continue;
            int value = 1 + std::max(0, score(pos));
            if (value > best) { best=value; at=pos; }
        }
        if (!at) return 0;
        candidate=end-at;
        // Each offered token maps to the next source position. A zero
        // denotes a partial edit, which must be realigned before reuse.
        // A suffix seen only in the answer (e.g. boilerplate in new
        // code) is not evidence of a long source edit. Begin with a
        // short proposal. Widen only for a verified, aligned source run.
        const int span=following && at<prompt && accepted>=6 ? maximum : 8;
        const int limit=std::min({room,candidate,span});
        int count=0, pos=at;
        next[0]=at;
        while (count<limit && pos<end) {
            const auto * edit=match_edit(ids,pos);
            if (!edit) {
                dst[count]=ids[pos++];
                next[++count]=pos;
                continue;
            }
            for(int j=0; j<edit->insert && count<limit; ++j) {
                dst[count]=ids[edit->output+j];
                next[++count]=j+1==edit->insert ? pos+edit->remove : 0;
            }
            pos+=edit->remove;
        }
        if (count<2) return 0;
        longest=std::max(longest,count);
        proposed += count;
        ++trials;
        return count;
    }

    void observe(int n, int kept, int end) {
        accepted += kept;
        source=0;
        if (following || kept>=2) {
            int boundary=kept;
            while (boundary && !next[boundary]) --boundary;
            if (next[boundary]<prompt) {
                source=next[boundary];
                output=end-(kept-boundary);
            }
        }
        if (kept >= 2) {
            alignment=candidate;
            horizon=end+20;
        } else if (candidate == alignment && !kept) {
            horizon=0;
        }
        if (source || kept*2 >= n) { misses = 0; return; }
        if (++misses >= 2) {
            skip = end + 32;
            misses = 0;
        }
    }
};
