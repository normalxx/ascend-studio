import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const suites = process.argv.slice(2)
if (!suites.length) suites.push('unit', 'integration')
for (const suite of suites) {
  if (!['unit', 'integration', 'e2e'].includes(suite)) throw Error('Unknown suite: ' + suite)
  const dir = join(root, 'tests', suite)
  const files = readdirSync(dir).filter(name => /^test-.+\.mjs$/.test(name)).sort()
  if (!files.length) throw Error('Empty suite: ' + suite)
  for (const file of files) {
    console.log('Running ' + suite + '/' + file)
    execFileSync(process.execPath, [join(dir, file)], {
      cwd: root,
      stdio: 'inherit',
      timeout: 180000,
    })
  }
}
