#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PWD/runtime/node/bin:$PATH"
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  echo "Build this local app on Apple Silicon macOS." >&2
  exit 1
fi
if [[ ! -x runtime/node/bin/node || ! -x runtime/python/bin/python || ! -f runtime/studio-tools/tools.cjs || ! -f runtime/web-tools/bundle/compiler.cjs ]]; then
  echo "Run npm ci --ignore-scripts and npm run setup first." >&2
  exit 1
fi
# Build a native arm64 worker. API-only builds must be requested explicitly.
if [[ "${ASCEND_API_ONLY:-0}" != 1 ]]; then
  node scripts/build-graph.mjs metal
fi
node node_modules/electron/install.js
name="Ascend Studio"
version=$(node -p "require('./package.json').version")
mkdir -p .test-output dist/macos
build="$(mktemp -d "$PWD/.test-output/pack.XXXXXX")"
out="$build/$name.app"
contents="$out/Contents"
res="$contents/Resources"
rt="$res/runtime"
app="$res/app"
bundle="local.normalxx.ascend-studio"
ditto node_modules/electron/dist/Electron.app "$out"
mv "$res/default_app.asar" "$build/"
mv "$contents/MacOS/Electron" "$contents/MacOS/$name"
plist="$contents/Info.plist"
plutil -remove ElectronAsarIntegrity "$plist"
for key in CFBundleExecutable CFBundleName CFBundleDisplayName; do
  plutil -replace "$key" -string "$name" "$plist"
done
plutil -replace CFBundleIdentifier -string "$bundle" "$plist"
# Bundle metadata requires numeric components, even for a preview npm version.
bundleVersion="${version%%-*}"
plutil -replace CFBundleShortVersionString -string "$bundleVersion" "$plist"
plutil -replace CFBundleVersion -string "$bundleVersion" "$plist"
for src in "$contents"/Frameworks/Electron\ Helper*.app; do
  base=$(basename "$src" .app)
  new="$name${base#Electron}"
  mv "$src/Contents/MacOS/$base" "$src/Contents/MacOS/$new"
  helper="$src/Contents/Info.plist"
  plutil -replace CFBundleName -string "$new" "$helper"
  plutil -replace CFBundleExecutable -string "$new" "$helper"
  plutil -replace CFBundleIdentifier -string "$bundle.helper" "$helper"
  mv "$src" "$contents/Frameworks/$new.app"
done

mkdir -p "$app" "$rt/node/bin" "$rt/node/lib/node_modules" "$rt/studio-tools" "$rt/python/"{bin,lib}
cp node_modules/electron/dist/LICENSE "$res/Electron-LICENSE"
cp node_modules/electron/dist/LICENSES.chromium.html "$res/"
cp package.json LICENSE THIRD_PARTY_NOTICES.md "$app/"
cp -R licenses "$app/"
mkdir -p "$rt/web-tools"
cp -R runtime/web-tools/bundle "$rt/web-tools/"
# Keep fly's desktop, UI, tools and Python workers in their original layout.
rsync -a --include='*/' --include='*.mjs' --include='*.cjs' --include='*.py' \
  --include='*.html' --include='*.css' --include='agent-instructions.md' \
  --exclude='*' src/ "$app/src/"
for module in browser dsh semantic; do
  mkdir "$rt/$module"
  cp runtime/"$module"/package*.json "$rt/$module/"
  rsync -a --exclude='napi-v6/win32' --exclude='napi-v6/linux' --exclude='napi-v6/darwin/x64' \
    "runtime/$module/node_modules" "$rt/$module/"
done
cp runtime/semantic/{encode.mjs,SHA256SUMS} "$rt/semantic/"
cp runtime/studio-tools/tools.cjs* runtime/studio-tools/checks.cjs* "$rt/studio-tools/"
cp runtime/node/bin/node "$rt/node/bin/"
if [[ "${ASCEND_API_ONLY:-0}" != 1 ]]; then
  mkdir -p "$rt/ascend/metal"
  cp runtime/ascend/metal/{ascend-graph,llama.cpp-LICENSE.txt,json-LICENSE.txt,vision-LICENSE.txt} "$rt/ascend/metal/"
  chmod 755 "$rt/ascend/metal/ascend-graph"
  codesign --force --sign - --timestamp=none "$rt/ascend/metal/ascend-graph"
fi
cp -R runtime/node/lib/node_modules/npm "$rt/node/lib/node_modules/"
for cmd in npm npx; do
  ln -s "../lib/node_modules/npm/bin/$cmd-cli.js" "$rt/node/bin/$cmd"
done
if [[ -f runtime/node/LICENSE ]]; then cp runtime/node/LICENSE "$rt/node/"; fi
pybase="$(runtime/python/bin/python -IBc 'import sys; print(sys.base_prefix)')"
cp -L "$pybase/bin/python3.12" "$rt/python/bin/"
rsync -a --exclude=__pycache__ --exclude=site-packages "$pybase/lib/python3.12" "$rt/python/lib/"
ln -s python3.12 "$rt/python/bin/python3"
ln -s python3.12 "$rt/python/bin/python"
"$rt/python/bin/python" -IBc 'import sqlite3, zipfile, ast, tomllib, sys, os; assert os.path.samefile(sys.prefix,sys.argv[1]), "Use a relocatable Python 3.12 installation"' "$rt/python"
"$rt/node/bin/node" -p 'process.arch + " " + process.version'

mkdir "$build/App.iconset"
node - "$build/App.iconset" <<'ICONS'
const fs = require('fs')
const sharp = require('./runtime/dsh/node_modules/sharp')
const defs = fs.readFileSync('src/ui/index.html', 'utf8').match(/<defs>[\s\S]*?<\/defs>/)[0]
const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 64 64" width="1024" height="1024">${defs}<rect x="5" y="5" width="54" height="54" rx="12" fill="#F7F8FF" stroke="#E2E6FF" stroke-width=".25"/><use xlink:href="#monogram" transform="translate(12,13) scale(.84)"/></svg>`
async function buildIcons(){
  for(const size of [16,32,128,256,512]) for(const scale of [1,2]){
    const dest=process.argv[2]+'/icon_'+size+'x'+size+(scale===2?'@2x':'')+'.png'
    await sharp(Buffer.from(svg)).resize(size*scale).png().toFile(dest)
  }
}
buildIcons().catch(e=>{console.error(e);process.exitCode=1})
ICONS
iconutil -c icns "$build/App.iconset" -o "$res/electron.icns"
codesign --force --deep --sign - --timestamp=none "$out"
codesign --verify --strict --deep --verbose=1 "$out"
if [[ "${ASCEND_API_ONLY:-0}" != 1 ]]; then
  "$rt/ascend/metal/ascend-graph" --probe
fi
dest="$(mktemp -d "$PWD/dist/macos/$version-XXXXXX")"
mv "$out" "$dest/"
echo "Local ad-hoc build: $dest/$name.app"
