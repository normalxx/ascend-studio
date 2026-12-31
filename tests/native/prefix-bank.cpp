#include "../../src/models/native/prefix-bank.hpp"
#include "../../src/models/native/state-budget.hpp"
#include <cassert>
#include <cstdio>

int main() {
    using namespace StateBudget;
    static_assert(!can_add(0,4096*mib,64*mib));
    static_assert(!can_add(8192*mib,1100*mib,94*mib));
    static_assert(can_add(8192*mib,1200*mib,94*mib));
    static_assert(!can_add(16384*mib,2048*mib,94*mib));
    static_assert(!can_add(16384*mib,4096*mib,257*mib));
    static_assert(!trim(8192*mib,900*mib));
    static_assert(trim(8192*mib,650*mib));
    static_assert(trim(16384*mib,1200*mib));
    static_assert(!trim(32768*mib,1600*mib));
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
    bank.put("ram",8,0,fill);
    bank.put("gpu",12,0,fill);
    assert(bank.remove_if([](const auto & frame){return frame.size()>8;}));
    assert(!bank.remove_if([](const auto & frame){return frame.size()>8;}));
    assert(bank.size()==8 && bank.take("gpu").empty());
    assert(bank.take("ram").size()==8 && bank.size()==0);
    // The active rewind needs more memory than the unoccupied remainder.
    bank.set_limit(256);
    bank.put("old",105,0,fill);
    bank.put("recent",104,0,fill);
    bank.set_limit(256-94);
    assert(bank.size()==104 && bank.take("old").empty());
    assert(bank.take("recent").size()==104 && bank.size()==0);
    bank.put("bad",8,0,[](auto & row){row.resize(4);return true;});
    assert(bank.size()==0);
    bank.put("a",22,0,[](auto &){return false;});
    assert(bank.size()==0 && bank.take("a").empty());
    std::puts("PASS byte and entry limits, pressure, expiry, failed write and single-use restore");
}
