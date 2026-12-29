#include "../../src/models/native/prefix-bank.hpp"
#include <cassert>
#include <cstdio>

int main() {
    PrefixBank bank;
    const auto fill=[](auto & row){row.at(0)=7;return true;};
    bank.put("0",10,0,fill);
    assert(bank.size()==0);
    bank.set_limit(35);
    bank.put("0",10,0,fill);
    bank.put("1",10,0,fill);
    bank.put("2",18,0,fill);
    assert(bank.size()==28 && bank.take("0").empty());
    auto seen=bank.take("2");
    assert(seen.size()==18 && seen[0]==7 && bank.take("2").empty());
    bank.put("3",18,seen.size(),fill);
    assert(bank.size()==10 && bank.take("3").empty());
    bank.put("1",16,seen.size(),fill);
    assert(bank.size()==16);
    bank.set_limit(0);
    assert(bank.size()==0);
    bank.set_limit(35);
    for(int i=0;i<5;++i)bank.put(std::to_string(i),1,0,fill);
    assert(bank.take("0").empty() && bank.size()==4);
    bank.set_limit(35,std::chrono::steady_clock::now()+std::chrono::minutes(11));
    assert(bank.size()==0);
    bank.put("a",22,0,[](auto &){return false;});
    assert(bank.size()==0 && bank.take("a").empty());
    std::puts("PASS byte and entry limits, pressure, expiry, failed write and single-use restore");
}
