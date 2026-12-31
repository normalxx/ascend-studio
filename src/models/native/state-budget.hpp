#pragma once
#include <algorithm>
#include <cstddef>

namespace StateBudget {
    constexpr size_t mib=1024*1024;
    constexpr size_t reserve(size_t total) {
        return std::clamp(total/8,768*mib,2048*mib);
    }
    // Separate thresholds avoid repeated allocate/evict cycles near the edge.
    constexpr bool can_add(size_t total,size_t free,size_t bytes) {
        const size_t room=std::min(free,total);
        return bytes && bytes<=256*mib && room>=bytes && room-bytes>=reserve(total);
    }
    constexpr bool trim(size_t total,size_t free) {
        return std::min(free,total)<reserve(total)*2/3;
    }
}
