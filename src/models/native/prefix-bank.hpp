#pragma once
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <list>
#include <string>
#include <utility>
#include <vector>

// Inactive conversations in the current namespace. The active sequence is
// already in model memory. Do not serialize anything until a client switch.
// Erase on take so a failed or cancelled replay cannot resurrect stale state.
template<class Payload>
class PrefixQueue {
    using Clock=std::chrono::steady_clock;
    struct Entry {
        std::string scope;
        Payload data;
        Clock::time_point saved;
    };
    std::list<Entry> items;
    size_t used=0;
    size_t budget=0;

    void evict() {
        used-=items.back().data.size();
        items.pop_back();
    }

public:
    static constexpr size_t ceiling=256u*1024*1024;

    void set_limit(size_t bytes,Clock::time_point now=Clock::now()) {
        budget=std::min(ceiling,bytes);
        while(!items.empty() && (used>budget ||
              now-items.back().saved>=std::chrono::minutes(10)))evict();
    }
    size_t size() const {return used;}
    template<class Predicate>
    bool remove_if(Predicate predicate) {
        const size_t before=used;
        for(auto i=items.begin();i!=items.end();) {
            if (!predicate(i->data)) {++i; continue;}
            used-=i->data.size();
            i=items.erase(i);
        }
        return before!=used;
    }
    Payload take(const std::string & key) {
        for(auto i=items.begin();i!=items.end();++i) {
            if(i->scope!=key)continue;
            used-=i->data.size();
            auto data=std::move(i->data);
            items.erase(i);
            return data;
        }
        return {};
    }
    template<class Save>
    void put(const std::string & key,size_t bytes,size_t in_flight,Save save) {
        if(!bytes || in_flight>=budget || bytes>budget-in_flight)return;
        take(key);
        while(!items.empty() && (items.size()>=4 || used>budget-in_flight-bytes))evict();
        Payload data(bytes);
        if(!save(data) || data.size()!=bytes)return;
        items.push_front({key,std::move(data),Clock::now()});
        used+=bytes;
    }
};

using PrefixBank=PrefixQueue<std::vector<uint8_t>>;
