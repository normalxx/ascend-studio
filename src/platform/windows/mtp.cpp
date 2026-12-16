// Converts only the routed experts. Ascend Core supplies the Qwen4 layout
// validator and dense tensor exporter, ggml supplies reference quantizers.
#include "infflow-mtp-gguf.h"
#include "ggml.h"
#include <cmath>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <stdexcept>
#include <vector>

namespace fs = std::filesystem;
static void require(bool ok) {
    if (!ok) throw std::runtime_error("unsupported or incomplete Qwen4 MTP");
}

static float convert(std::istream& src, std::ostream& out, int type, size_t width, size_t rows) {
    require(type >= 0 && type < GGML_TYPE_COUNT);
    const auto *from = ggml_get_type_traits(static_cast<ggml_type>(type));
    const auto *to = ggml_get_type_traits(GGML_TYPE_NVFP4);
    require(from && from->blck_size > 0 && width % from->blck_size == 0 &&
            to && to->from_float_ref && width % to->blck_size == 0);
    const size_t elements = width * rows;
    std::vector<char> data(elements / from->blck_size * from->type_size);
    src.read(data.data(), data.size());
    if (type == GGML_TYPE_NVFP4) {
        out.write(data.data(), data.size());
        return 1.0f;
    }
    std::vector<float> values(elements);
    if (type == GGML_TYPE_F32) {
        std::memcpy(values.data(), data.data(), data.size());
    } else {
        require(from->to_float != nullptr);
        from->to_float(data.data(), values.data(), elements);
    }
    float maximum = 0;
    for (float value : values) {
        require(std::isfinite(value));
        if (std::fabs(value) > maximum) maximum = std::fabs(value);
    }
    const float scale = maximum ? maximum / (448.f * 6.f) : 1.f;
    require(scale > 0 && std::isfinite(1.f / scale));
    for (float& value : values) value /= scale;
    std::vector<char> packed(elements / to->blck_size * to->type_size);
    to->from_float_ref(values.data(), packed.data(), elements);
    out.write(packed.data(), packed.size());
    return scale;
}

static void pack(const fs::path& dir) {
    std::map<std::string, int> fields;
    {
        std::ifstream meta(dir / "experts.txt");
        std::string key, format;
        require(bool(meta >> key >> format) && key == "format" && format == "native");
        int n;
        while (meta >> key >> n) fields[key] = n;
    }
    require(fields.at("n_expert") == 256 && fields.at("n_embd") == 2048 && fields.at("n_ff") == 512);
    const auto input = dir / "experts.bin";
    const auto output = dir / "experts.ascend";
    std::ifstream src(input, std::ios::binary);
    std::ofstream out(output, std::ios::binary);
    src.exceptions(std::ios::badbit | std::ios::failbit);
    out.exceptions(std::ios::badbit | std::ios::failbit);
    for (int i = 0; i < 256; i++) {
        const float scales[4] = {
            convert(src, out, fields.at("gu_type"), 2048, 512),
            convert(src, out, fields.at("gu_type"), 2048, 512),
            convert(src, out, fields.at("d_type"), 512, 2048), 0.f,
        };
        out.write(reinterpret_cast<const char*>(scales), sizeof(scales));
    }
    require(static_cast<uint64_t>(src.tellg()) == fs::file_size(input));
    src.close();
    out.close();
    constexpr auto blob = 3ull * 2048 * 512 / 64 * 36 + 4 * sizeof(float);
    require(fs::file_size(output) == blob * 256);
    std::ofstream meta(dir / "experts.txt");
    meta.exceptions(std::ios::badbit | std::ios::failbit);
    meta << "format native\ngu_type " << GGML_TYPE_NVFP4 << "\nd_type " << GGML_TYPE_NVFP4
         << "\nn_expert 256\nn_embd 2048\nn_ff 512\nblob_bytes " << blob << '\n';
    meta.close();
    fs::remove(input);
    // The draft loader uses a fixed filename. Both names address the same data.
    fs::create_hard_link(output, input);
}

int wmain(int argc, wchar_t **argv) {
    try {
        if (argc != 3) return 2;
        const fs::path dir(argv[2]);
        require(fs::create_directory(dir));
        inf_convert_mtp_gguf(fs::path(argv[1]), dir, inf_mtp_gguf_layout::qwen4_standalone);
        pack(dir);
        std::cout << "Qwen4 MTP: 256 experts, NVFP4\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
