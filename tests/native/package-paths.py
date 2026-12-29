"""Run python -B tests/native/package-paths.py before distributing workers."""
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory

verify = run_path(str(Path(__file__).resolve().parents[2] /
                      'scripts/package-windows.py'))['verify_worker_paths']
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
print('PASS worker path screening')
