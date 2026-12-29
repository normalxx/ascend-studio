#pragma once
// Only included by the OpenCL worker. The graph registry currently labels
// every device as discrete. Query the ICD for the memory-sharing capability.
#define CL_TARGET_OPENCL_VERSION 120
#include <CL/cl.h>
#include <array>
#include <cstring>

static bool opencl_unified_memory(const char * description) {
    std::array<cl_platform_id,16> platforms{};
    cl_uint count = 0;
    if (clGetPlatformIDs(platforms.size(),platforms.data(),&count) != CL_SUCCESS) return false;
    for (size_t i=0; i<count && i<platforms.size(); ++i) {
        std::array<cl_device_id,16> devices{};
        cl_uint n = 0;
        if (clGetDeviceIDs(platforms[i],CL_DEVICE_TYPE_GPU,devices.size(),devices.data(),&n) != CL_SUCCESS) continue;
        for (size_t j=0; j<n && j<devices.size(); ++j) {
            char name[512] = {};
            cl_bool shared = CL_FALSE;
            if (clGetDeviceInfo(devices[j],CL_DEVICE_NAME,sizeof(name)-1,name,nullptr) == CL_SUCCESS &&
                std::strcmp(name,description)==0 &&
                clGetDeviceInfo(devices[j],CL_DEVICE_HOST_UNIFIED_MEMORY,sizeof(shared),&shared,nullptr)==CL_SUCCESS &&
                shared==CL_TRUE) return true;
        }
    }
    return false;
}
