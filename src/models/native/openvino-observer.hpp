#pragma once
#include <openvino/runtime/compiled_model.hpp>
#include <openvino/runtime/infer_request.hpp>
#include <openvino/runtime/properties.hpp>
#include <atomic>
#include <cstdlib>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>

// One runtime, one explicit plugin per worker. Offloaded layer counts
// alone cannot prove that a request reached that plugin. Verify each
// compiled request once and count only completed infer() calls.
namespace {
    std::atomic<unsigned> ov_finished{0};
    std::mutex ov_observer;
    std::weak_ptr<ov::InferRequest> ov_last_verified;
    std::string ov_target;

    void studio_verified_infer(const std::shared_ptr<ov::InferRequest> & request) {
        std::lock_guard<std::mutex> guard(ov_observer);
        if (ov_last_verified.lock()!=request) {
            const auto devices=request->get_compiled_model().get_property(ov::execution_devices);
            const auto * expected=std::getenv("GGML_OPENVINO_DEVICE");
            if (!expected || devices.size()!=1 || devices.front().empty() ||
                devices.front().size()>32 ||
                (devices.front()!=expected && devices.front().find(std::string(expected)+".")!=0) ||
                (!ov_target.empty() && ov_target!=devices.front()))
                throw std::runtime_error("OpenVINO execution device mismatch");
            ov_target=devices.front();
            ov_last_verified=request;
        }
        ++ov_finished;
    }
}

extern "C" unsigned studio_ov_completed() {
    return ov_finished.load();
}
extern "C" const char * studio_ov_target() {
    // Only read after the synchronous graph has finished.
    return ov_target.c_str();
}
