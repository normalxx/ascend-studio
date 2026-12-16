"""Fast source checks. Use a clean checkout with Python and Node.js on PATH."""
from pathlib import Path
import ast
import json
import re
import subprocess

root = Path(__file__).resolve().parents[1]
sources = [*root.glob('*.mjs'), *root.glob('*.cjs'),
           *root.glob('runtime/*/*.mjs'), *root.glob('scripts/*.mjs')]
for file in sources:
    subprocess.run(['node', '--check', file], check=True)
for file in [*root.glob('*.py'), *root.glob('scripts/*.py'),
             *root.glob('runtime/collaboration/*.py')]:
    ast.parse(file.read_text(encoding='utf-8'), filename=str(file))
for file in [*root.glob('package*.json'), *root.glob('runtime/*/package*.json')]:
    json.loads(file.read_text(encoding='utf-8'))
for file in [*root.glob('*.md'), *root.glob('docs/*.md')]:
    for href in re.findall(r'\]\(([^)\s]+)\)', file.read_text(encoding='utf-8')):
        if not href.startswith(('https://','http://','#')):
            dest = (file.parent / href.split('#')[0]).resolve()
            if not dest.is_relative_to(root) or not dest.is_file():
                raise SystemExit(f'Broken local link in {file.name}: {href}')
for lang, name in (('en','README.md'),('zh','README.zh-CN.md')):
    body = (root / name).read_text(encoding='utf-8')
    for shot in ('workspace','models','tools'):
        if f'(docs/{lang}/{shot}.png)' not in body:
            raise SystemExit(f'Missing {lang} screenshot for {shot}')
print('PASS syntax, manifests, local links and localized screenshot references')
