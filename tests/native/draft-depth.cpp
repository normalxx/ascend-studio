#include "../../src/models/native/draft-depth.hpp"
#include <cassert>
#include <iostream>
#include <random>

int main() {
    DraftDepth state;
    assert(state.limit(8)==2);
    for(int i=0;i<4;++i)state.observe(2,2);
    assert(state.depth==2);
    state.observe(2,2);
    assert(state.depth==4);
    // A short end-of-window offer is not a depth signal.
    for(int k=0;k<10;++k)state.observe(1,0);
    state.observe(4,3);
    assert(state.depth==4 && state.limit(3)==3);
    state.observe(4,0);
    assert(state.depth==2);
    for(int k=0;k<3;++k)state.observe(2,0);
    assert(state.depth==2);
    for(int k=0;k<5;++k)state.observe(1,1);
    assert(state.depth==2 && state.streak==0);
    std::mt19937 random(7);
    for(int i=0;i<100000;++i){
        const int room=int(random()%9);
        const int n=state.limit(room);
        assert(n>=0 && n<=room && n<=4);
        if(n>0)state.observe(n,int(random()%(n+1)));
        assert(state.depth==2 || state.depth==4);
    }
    state={};
    assert(state.depth==2 && !state.streak);
    std::cout<<"PASS adaptive head growth, contraction, reset and 100000 bounded trials\n";
}
