#pragma once
#include <algorithm>

// Reset for every answer. Only extend a run of fully verified head
// predictions. Ignore suffix lookups and short offers near the window
// boundary. Rejected surplus work on host experts is expensive.
struct DraftDepth {
    int depth=2;
    int streak=0;
    int limit(int ceiling) const {return std::min(depth,ceiling);}
    void observe(int n,int accepted) {
        if(n!=depth || accepted<0 || accepted>n)return;
        if(depth==2){
            streak=accepted==n?streak+1:0;
            if(streak>=5){
                depth=4;
                streak=0;
            }
        }else if(accepted<=2){
            depth=2;
            streak=0;
        }
    }
};
