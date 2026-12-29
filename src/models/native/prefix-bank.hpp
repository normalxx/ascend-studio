#pragma once
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <list>
#include <string>
#include <utility>
#include <vector>

// Inactive, explicitly keyed local API requests only. The active sequence is
// already in model memory. Do not serialize anything until a client switch.
// Erase on take so a failed or cancelled replay cannot resurrect stale state.
class PrefixBank {
    using Clock=std::chrono::steady_clock;
    struct Entry {
        std::string scope;
        std::vector<uint8_t> data;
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
    std::vector<uint8_t> take(const std::string & key) {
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
        std::vector<uint8_t> data(bytes);
        if(!save(data))return;
        items.push_front({key,std::move(data),Clock::now()});
        used+=bytes;
    }
};
