#include "../../src/models/native/expert-layout.hpp"
#include <cassert>
#include <cstdio>
#include <regex>

int main(){
    using Layout=ExpertLayout;
    const auto M=Layout::mib;
    Layout layout;
    layout.add("token_embd.weight",200*M);
    layout.add("output.weight",100*M);
    layout.add("blk.0.ffn_gate_shexp.weight",150*M);
    layout.add("blk.0.ffn_gate_exps.weight",200*M);
    layout.add("blk.0.ffn_down_exps.weight",100*M);
    layout.add("blk.2.ffn_gate_up_exps.weight",600*M);
    layout.add("blk.10.ffn_up_exps.weight",300*M);
    assert(layout.total==1650*M && layout.groups==3);
    const auto split=layout.fit(900*M,"resident");
    assert(split && split.host==2 && split.gpu==1 && split.weights==550*M);
    const std::regex match(split.pattern);
    assert(std::regex_search("blk.0.ffn_gate_exps.weight",match));
    assert(std::regex_search("blk.2.ffn_gate_up_exps.weight",match));
    assert(!std::regex_search("blk.10.ffn_up_exps.weight",match));
    assert(!std::regex_search("blk.0.ffn_gate_shexp.weight",match));
    assert(!std::regex_search("blk.0.ffn_gate_inp.weight",match));
    assert(!std::regex_search("fake.blk.0.ffn_down_exps.weight",match));
    assert(!layout.fit(249*M,"host"));
    assert(!layout.fit(504*M,"cache"));
    assert(!layout.fit(751*M,"unknown"));
    assert(!layout.fit(2048*M,"resident"));
    const auto cached=layout.fit(750*M+4096,"cache");
    assert(cached && cached.host==3 && !cached.gpu && cached.cache==500*M);
    assert(Layout::layer("blk.0.ffn_up_exps.weight")==0);
    assert(Layout::layer("blk.511.ffn_down_exps.weight")==511);
    assert(Layout::layer("blk.9999999999999.ffn_up_exps.weight")==-1);
    assert(Layout::layer("blk.00.ffn_up_exps.weight")==-1);
    assert(Layout::layer("blk..ffn_up_exps.weight")==-1);
    assert(Layout::layer("blk.0.ffn_up_exps_bad.weight")==-1);
    layout.add("broken",Layout::limit);
    assert(!layout.fit(750*M,"cache"));
    Layout tied;
    tied.add("token_embd.weight",128*M);
    tied.add("blk.7.ffn_gate_exps.weight",512*M);
    assert(!tied.fit(127*M,"host"));
    assert(tied.fit(129*M,"host").weights==128*M);
    Layout lookup;
    lookup.add("per_layer_token_embd.weight",11000*M);
    lookup.add("token_embd.weight",300*M);
    lookup.add("output.weight",500*M);
    lookup.add("blk.0.ffn_up_exps.weight",404*M);
    lookup.add("blk.1.ffn_up_exps.weight",404*M);
    const auto ple=lookup.fit(940*M,"resident");
    assert(ple && ple.weights==904*M && ple.host==1 && ple.gpu==1);
    std::puts("PASS expert layout, mixed sizes, tied weights and cache bounds");
}
