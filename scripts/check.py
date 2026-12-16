"""Fast source checks. Use a clean checkout with Python and Node.js on PATH."""
from pathlib import Path
import ast
import json
import re
import subprocess

root = Path(__file__).resolve().parents[1]
# Check first-party sources only. The runtime may contain a full npm tree.
directories = ('src', 'tests', 'scripts')
sources = [file for directory in directories for file in (root / directory).rglob('*')
           if file.is_file() and 'node_modules' not in file.parts]
sources.extend(path for path in root.glob('runtime/*/*.mjs') if path.is_file())
for file in sorted(sources):
    if file.suffix in {'.mjs', '.cjs'}:
        subprocess.run(['node', '--check', file], check=True)
    elif file.suffix == '.py':
        ast.parse(file.read_text(encoding='utf-8'), filename=str(file))

for file in [*root.glob('package*.json'), *root.glob('runtime/*/package*.json')]:
    json.loads(file.read_text(encoding='utf-8'))

def check_target(base, href):
    dest = (base.parent / href.split('#')[0]).resolve()
    if not dest.is_relative_to(root) or not dest.is_file():
        raise SystemExit(f'Broken local path in {base.relative_to(root)}: {href}')

manifest = root / 'package.json'
check_target(manifest, json.loads(manifest.read_text(encoding='utf-8'))['main'])
for file in sources:
    if file.suffix == '.html':
        for path in re.findall(r'(?:src|href)="([^"]+)"', file.read_text(encoding='utf-8')):
            if not path.startswith(('https://', 'http://', '#', 'data:')):
                check_target(file, path)
    elif file.suffix in {'.mjs', '.cjs'} and file.is_relative_to(root / 'src'):
        for path in re.findall(r"""(?:\bfrom\s+|\bimport\s*)['"](\.\.?/[^'"]+)['"]""",
                               file.read_text(encoding='utf-8')):
            check_target(file, path)

for file in [*root.glob('*.md'), *(root / 'docs').rglob('*.md'),
             *(f for f in sources if f.suffix == '.md')]:
    for href in re.findall(r'\]\(([^)\s]+)\)', file.read_text(encoding='utf-8')):
        if not href.startswith(('https://', 'http://', '#')):
            check_target(file, href)
for lang, name in (('en','README.md'),('zh','README.zh-CN.md')):
    body = (root / name).read_text(encoding='utf-8')
    for shot in ('workspace','models','tools'):
        if f'(docs/{lang}/{shot}.png)' not in body:
            raise SystemExit(f'Missing {lang} screenshot for {shot}')
print('PASS syntax, manifests, local links and localized screenshot references')
