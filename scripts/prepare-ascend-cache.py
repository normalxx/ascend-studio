"""Produce a small overlay for a separately licensed Windows Qwen4 Core checkout."""
import argparse
import re
from pathlib import Path


def prepare(source, output):
    source, output = source.resolve(), output.resolve()
    if source == output or source in output.parents or output in source.parents:
        raise ValueError("Use a separate build directory outside the native source tree")
    headers = list((source / "include").glob("*/core/qwen4_nvfp4_cache.hpp"))
    if len(headers) != 1:
        raise ValueError("Expected one supported Qwen4 cache writer")
    reader = source / "src/core/expert_source.cpp"
    header = headers[0]
    writer = header.read_text(encoding="utf-8")
    loader = reader.read_text(encoding="utf-8")
    markers = re.findall(r'L"(\.[a-z0-9_-]+-nvfp4)"', writer)
    old = 'pack_dir + "/experts.bin"'
    if (writer.count('L"experts.bin"') != 3 or writer.count('L"experts.bin.part"') != 2
            or len(markers) != 2 or len(set(markers)) != 1 or loader.count(old) != 2):
        raise ValueError("Unknown cache layout. Review writer, verifier, eviction and reader together.")

    # Keep the native identity checks, atomic publication, seals and space budget.
    writer = writer.replace("experts.bin", "experts.ascend").replace(markers[0], ".ascend-nvfp4")
    # Existing non-cache packs keep their original layout. No file is renamed at runtime.
    loader = loader.replace(old, 'pack_dir + ((!pack_dir.empty() && '
        'std::filesystem::exists(std::filesystem::u8path(pack_dir) / ".ascend-nvfp4")) '
        '? "/experts.ascend" : "/experts.bin")')
    for path, contents in [(header, writer), (reader, loader)]:
        target = output / path.relative_to(source)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(contents, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    prepare(args.source, args.output)
