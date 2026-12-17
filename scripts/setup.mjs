import { platform } from '../src/platform/index.mjs'
import { spawnSync } from 'node:child_process'
import { mkdirSync, copyFileSync, cpSync, existsSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'

if (Number(process.versions.node.split('.')[0]) < 24)
  throw Error('Use Node.js 24 or later on Windows x64.')
const node = process.execPath
const npm = process.env.npm_execpath
if (!npm || !npm.endsWith('npm-cli.js')) throw Error('Use npm run setup.')
function run(file, args, cwd = process.cwd()) {
  const result = spawnSync(file, args, { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error('Setup failed in ' + cwd)
}
const rt = resolve(import.meta.dirname, '../runtime')
const js = join(rt, 'node')
mkdirSync(js, { recursive: true })
copyFileSync(node, platform.nodePath(rt))
cpSync(dirname(dirname(npm)), join(js, 'node_modules/npm'), { recursive: true })
const py = join(rt,'python')
run(process.env.ASCEND_PYTHON || platform.pythonName, ['-m','venv','--without-pip',py])
if (!existsSync(platform.pythonPath(rt))) throw Error('Python environment unavailable')
for (const folder of ['dsh','browser','studio-tools','semantic']) {
  run(node,[npm,'ci','--ignore-scripts','--no-audit','--no-fund'],join(rt,folder))
}
run(node, ['node_modules/esbuild/bin/esbuild','exports.mjs','--bundle','--platform=node',
  '--target=node24','--format=cjs','--minify','--legal-comments=linked','--outfile=tools.cjs'],
  join(rt,'studio-tools'))
console.log('Ready. Run npm test, then npm start.')
