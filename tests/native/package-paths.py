"""Run python -B tests/native/package-paths.py before distributing workers."""
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory

package = run_path(str(Path(__file__).resolve().parents[2] / 'scripts/package-windows.py'))
verify = package['verify_worker_paths']
with TemporaryDirectory() as temp:
    root = Path(temp) / 'build-root'
    binary = Path(temp) / 'ascend-graph.exe'
    binary.write_bytes(b'MZ\0graph/ggml/worker.cpp')
    verify(binary, root)
    for bad in (r'Z:\UsErs\example\cache', 'T:' + '/Users/example', '/home/example',
                '/Users/example', str(root), str(Path.home())):
        for enc in ('utf-8', 'utf-16le'):
            binary.write_bytes(b'X' * (1024 * 1024 - 3) + bad.encode(enc))
            try:
                verify(binary, root)
            except ValueError:
                continue
            raise AssertionError('Leaked worker path accepted')
    gpu = Path(temp) / 'hip'
    gpu.mkdir()
    fast = gpu / 'ascend-graph-gfx1151.exe'
    fast.write_bytes(b'MZ')
    def expect_failure(message):
        try:
            package['verify_graph_workers'](Path(temp), root)
        except ValueError as error:
            assert message in str(error), str(error)
        else:
            raise AssertionError('Incomplete worker package accepted')
    expect_failure('fallback')
    (gpu / 'ascend-graph.exe').write_bytes(b'MZ')
    for name in ('llama.cpp', 'json', 'vision', 'strix'):
        (gpu / (name + '-LICENSE.txt')).write_text('notice', encoding='utf-8')
    expect_failure('strix-json-LICENSE')
    (gpu / 'strix-json-LICENSE.txt').write_text('notice', encoding='utf-8')
    package['verify_graph_workers'](Path(temp), root)
    fast.write_bytes(str(root).encode())
    expect_failure('path')
print('PASS worker path screening and companion notices')
