"""Wrap a reviewed, standalone Windows x64 staging tree in a per-user installer."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

def verify_worker_paths(binary, root):
    # CUDA may expand __FILE__ before MSVC applies /pathmap. Check the
    # final image in both encodings, including names crossing read blocks.
    needles = set()
    for source in (root, Path.home()):
        for sep in ('/', '\\'):
            name = str(source).replace('\\', sep).replace('/', sep).rstrip(sep)
            if len(name) < 4:
                continue
            for enc in ('utf-8', 'utf-16le'):
                needles.add(name.lower().encode(enc))
    for path in (':/users/', ':\\users\\', '/home/', '/users/'):
        for enc in ('utf-8', 'utf-16le'):
            needles.add(path.encode(enc))
    overlap = max(map(len, needles)) - 1
    tail = b''
    with binary.open('rb') as stream:
        while block := stream.read(1024 * 1024):
            data = tail + block.lower()
            if any(pattern in data for pattern in needles):
                raise ValueError('Worker contains a build or user path. Rebuild in a neutral directory.')
            tail = data[-overlap:]

def verify_desktop_helper(helper, root):
    sources = list((root/'src/platform/windows').glob('*.cs'))
    if not sources or helper.stat().st_mtime_ns < max(p.stat().st_mtime_ns for p in sources):
        raise ValueError(f'Stale {helper.name}. Run npm run build:desktop and restage the executable.')
    built = root / 'runtime/ascend' / helper.name
    if built.is_file() and hashlib.sha256(built.read_bytes()).digest() != hashlib.sha256(helper.read_bytes()).digest():
        raise ValueError('Staged Windows helper differs from the local production build.')

def verify_graph_workers(runtime, root):
    for binary in runtime.glob('*/ascend-graph*.exe'):
        graph = binary.parent
        if binary.name == 'ascend-graph.exe':
            notices = ('llama.cpp-LICENSE.txt', 'json-LICENSE.txt', 'vision-LICENSE.txt')
        elif graph.name == 'hip' and binary.name == 'ascend-graph-gfx1151.exe':
            if not (graph / 'ascend-graph.exe').is_file():
                raise ValueError('Missing standard HIP fallback')
            notices = ('strix-LICENSE.txt', 'strix-json-LICENSE.txt')
        else:
            raise ValueError('Unexpected graph worker')
        verify_worker_paths(binary, root)
        for name in notices:
            notice = graph / name
            if not notice.is_file() or not notice.read_text(encoding='utf-8').strip():
                raise ValueError(f'Missing worker license {name}')


def unified_manifest(stage, version, files):
    """Validate the complete x64 distribution before invoking the installer compiler."""
    runtime = stage/'resources/runtime/ascend'
    backends = ('cuda', 'hip', 'vulkan', 'opencl', 'cpu')
    required = [runtime/k/'ascend-graph.exe' for k in backends]
    required += [runtime/k/'runtime/vcruntime140.dll' for k in backends]
    required += [runtime/k/p for k in ('cuda','vulkan')
                 for p in ('ascend-server.exe','engines/ascend/ascend.dll')]
    required += [runtime/'cuda'/p for p in (
        'qwen4/ascend-qwen4.exe','engines/ascend/ascend-mtp.exe',
        'runtime/cublas64_13.dll','runtime/cublasLt64_13.dll','runtime/cudart64_13.dll',
        'runtime/cuda_cudart-LICENSE.txt','runtime/libcublas-LICENSE.txt')]
    hip = runtime/'hip'
    required += [hip/'ascend-graph-gfx1151.exe', hip/'gfx1151-only']
    required += [hip/'runtime'/f'{lib}.dll' for lib in (
        'amdhip64_7','amd_comgr','hipblas','libhipblaslt','rocblas','rocsolver',
        'hiprtc0714','hiprtc-builtins0714','rocm_kpack')]
    required += [stage/'licenses/ROCm'/name for name in (
        'hip-LICENSE.md','hipamd-LICENSE.md','clr-LICENSE.md','kpack-LICENSE.txt',
        'amd_comgr/LICENSE.txt','rocm-core/LICENSE.md','hipblas/LICENSE.md',
        'hipblas-common/LICENSE.md','hipblaslt/LICENSE.md','rocblas/LICENSE.md',
        'rocsolver/LICENSE.md')]
    for path in required:
        if not path.is_file() or not path.stat().st_size:
            raise ValueError(f'Missing unified component {path.relative_to(stage)}')
    for lib in ('rocblas','hipblaslt'):
        kernels = hip/'runtime'/lib/'library/gfx1151'
        for suffix in ('dat','hsaco'):
            if not any(p.is_file() and p.stat().st_size for p in kernels.glob(f'*.{suffix}')):
                raise ValueError(f'Missing {lib} gfx1151 {suffix} files')
    # A relative inventory permits verification on a machine with no SDK or Git.
    index = Path('resources/backend-manifest.json')
    payload = {}
    for rel in files:
        if rel == index:
            continue
        with (stage/rel).open('rb') as stream:
            payload[rel.as_posix()] = hashlib.file_digest(stream, 'sha256').hexdigest()
    result = dict(format=1, version=version, target='win32-x64', backends=backends,
                  hipTargets=['gfx1151'], sha256=payload)
    (stage/index).write_text(json.dumps(result, sort_keys=True, indent=2)+'\n',encoding='utf-8')
    return index

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('stage', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--icon', required=True, type=Path)
    parser.add_argument('--compiler', default='makensis.exe')
    parser.add_argument('--unified', action='store_true',
                        help='Require all Windows x64 release backends and index the payload')
    parser.add_argument('--fast', action='store_true', help='Use zlib for faster builds')
    args = parser.parse_args()
    stage = args.stage.resolve(strict=True)
    out = args.output.resolve()
    if out.is_relative_to(stage):
        raise ValueError('Keep output outside the staging tree')
    out.mkdir(parents=True, exist_ok=True)
    pkg = json.loads((stage/'resources/app/package.json').read_text(encoding='utf-8'))
    version = pkg['version']
    match = re.fullmatch(r'(\d+)\.(\d+)\.(\d+)(?:-fly\.(\d+))?', version)
    if not match or pkg['name'] != 'ascend-studio':
        raise ValueError('Unexpected package')
    target = out/f'Ascend-Studio-{version}-Setup-x64.exe'
    if target.exists():
        raise FileExistsError(target)
    terms = stage/'licenses/Ascend-LICENSE.txt'
    for path in [stage/'Ascend Studio.exe', terms, stage/'resources/app'/pkg['main'],
                 stage/'resources/runtime/node/node.exe', stage/'resources/runtime/python/python.exe']:
        if not path.is_file():
            raise FileNotFoundError(path)
    if (stage/'resources/app/src/tools/project-check.mjs').is_file():
        launcher = stage / 'resources/runtime/ascend/ascend-job.exe'
        if not launcher.is_file():
            raise ValueError('Missing check launcher. Run npm run build:desktop.')
        verify_desktop_helper(launcher, Path(__file__).resolve().parents[1])
    if (stage/'resources/app/src/tools/desktop.mjs').is_file():
        helper = stage / 'resources/runtime/ascend/ascend-desktop.exe'
        if not helper.is_file():
            raise ValueError('Build the Windows accessibility helper with npm run build:desktop')
        verify_desktop_helper(helper, Path(__file__).resolve().parents[1])
        detector = stage / 'resources/runtime/semantic'
        for item in [detector/'detect.mjs', stage/'licenses/Studio/yolox-LICENSE.txt']:
            if not item.is_file() or not item.stat().st_size:
                raise FileNotFoundError(item)
        with (detector/'model/yolox.onnx').open('rb') as weights:
            if hashlib.file_digest(weights, 'sha256').hexdigest() != 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063':
                raise ValueError('Invalid YOLOX-S weights')
    verify_graph_workers(stage/'resources/runtime/ascend', Path(__file__).resolve().parents[1])
    dirs, files = set(), []
    size = 0
    for entry in sorted(stage.rglob('*')):
        rel = entry.relative_to(stage)
        if (entry.is_symlink() or entry.is_junction() or not entry.resolve().is_relative_to(stage)
            or any(x.lower() in {'.git','.npmrc','.env','ascend-data','logs','__pycache__'} for x in rel.parts)
            or entry.suffix.lower() in {'.pyc','.pdb','.env','.enc','.key','.pem','.gguf','.ascend',
                                         '.basalt','.part','.log','.db','.sqlite','.pfx','.nvfp4'}):
            raise ValueError(f'Unexpected staging entry {rel}')
        if entry.is_file():
            size += entry.stat().st_size
            files.append(rel)
            dirs.update(rel.parents)
    if args.unified:
        index = Path('resources/backend-manifest.json')
        if index in files:
            size -= (stage/index).stat().st_size
            files.remove(index)
        manifest = unified_manifest(stage, version, files)
        size += (stage/manifest).stat().st_size
        files.append(manifest)
        files.sort()
    # Only uninstall files that this package owns. Never recursively remove an install folder.
    install, remove = [], []
    previous = None
    for rel in files:
        if rel.parent != previous:
            previous = rel.parent
            dest = '' if previous == Path('.') else '\\'+str(previous)
            install.append('SetOutPath "$INSTDIR'+dest.replace('$','$$')+'"')
        install.append('File "'+str(stage/rel).replace('$','$$')+'"')
        remove.append('Delete "$INSTDIR\\'+str(rel).replace('$','$$')+'"')
    for path in sorted(dirs, key=lambda p:len(p.parts), reverse=True):
        if path != Path('.'):
            remove.append('RMDir "$INSTDIR\\'+str(path).replace('$','$$')+'"')
    with tempfile.TemporaryDirectory() as temp:
        defines = dict(OUTPUT=target, VER=version, ICON=args.icon.resolve(strict=True),
                       NUMVER='.'.join(match.groups(default='0')), TERMS=terms, KIB=(size+1023)//1024)
        for key, lines in [('INSTALL',install), ('REMOVE',remove)]:
            defines[key] = Path(temp)/(key+'.nsh')
            defines[key].write_text('\n'.join(lines)+'\n', encoding='utf-8-sig')
        if args.fast:
            defines['FAST_BUILD'] = 1
        if args.unified:
            defines['UNIFIED'] = 1
        subprocess.run([args.compiler,'/V2',*(f'/D{k}={v}' for k,v in defines.items()),
                        str(Path(__file__).with_name('windows.nsi'))], check=True)
    with target.open('rb') as stream:
        digest = hashlib.file_digest(stream,'sha256').hexdigest()
    target.with_suffix('.exe.sha256').write_text(f'{digest}  {target.name}\n',encoding='ascii')
    print(target.name, target.stat().st_size, digest)

if __name__ == '__main__':
    main()
