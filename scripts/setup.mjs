import { platform } from '../src/platform/index.mjs'
import { spawnSync } from 'node:child_process'
import { mkdirSync, cpSync, existsSync, realpathSync, symlinkSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'

if (Number(process.versions.node.split('.')[0]) < 24)
  throw Error('Use Node.js 24 or later.')
const node = process.execPath
const npm = process.env.npm_execpath
if (!npm || !npm.endsWith('npm-cli.js')) throw Error('Use npm run setup.')
function run(file, args, cwd = process.cwd()) {
  const result = spawnSync(file, args, { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error('Setup failed in ' + cwd)
}
const rt = resolve(import.meta.dirname, '../runtime')
// npm may already be running from the local runtime on a repeat setup.
function copy(source, dest) {
  if (existsSync(dest) && realpathSync(dest) === source) return
  mkdirSync(dirname(dest), {recursive:true})
  cpSync(source, dest, {recursive:true, verbatimSymlinks:true})
}
const binary = realpathSync(node)
if(process.platform==='win32'){
  const {buildCheck}=await import('./build-check.mjs')
  buildCheck(join(rt,'ascend'))
}
copy(binary, platform.nodePath(rt))
copy(dirname(dirname(realpathSync(npm))), platform.npmRoot(rt))
const mac = process.platform === 'darwin'
if (mac) {
  const license = join(dirname(dirname(binary)), 'LICENSE')
  if (existsSync(license)) copy(license, join(rt, 'node/LICENSE'))
  for (const name of ['npm', 'npx']) {
    const link = join(rt, 'node/bin', name)
    if (!existsSync(link)) symlinkSync('../lib/node_modules/npm/bin/' + name + '-cli.js', link)
  }
}
const py = join(rt, 'python')
if (process.env.ASCEND_PYTHON || !existsSync(platform.pythonPath(rt)))
  run(process.env.ASCEND_PYTHON || platform.pythonName, ['-I','-m','venv','--without-pip',py])
if (mac) run(platform.pythonPath(rt), ['-IBc',
  'import sys, sqlite3, tomllib; sys.version_info[:2] == (3, 12) or sys.exit("Set ASCEND_PYTHON to Python 3.12.")'])
if (!existsSync(platform.pythonPath(rt))) throw Error('Python environment unavailable')
for (const folder of ['dsh','browser','studio-tools','web-tools','semantic']) {
  run(node,[npm,'ci','--ignore-scripts','--no-audit','--no-fund'],join(rt,folder))
  if(folder==='web-tools')run(node,['build.mjs'],join(rt,folder))
}
for(const [entry,out] of [['exports','tools'],['checks','checks']])
  run(node, ['node_modules/esbuild/bin/esbuild',entry+'.mjs','--bundle','--platform=node',
    '--target=node24','--format=cjs','--minify','--legal-comments=linked','--outfile='+out+'.cjs'],
    join(rt,'studio-tools'))
if (process.platform==='win32') run(node,['scripts/setup-vision.mjs'])
console.log('Ready. Run npm test, then npm start.')
