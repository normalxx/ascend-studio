import {execFileSync} from 'node:child_process'
for (const test of ['core','scheduler','transport','studio','unified','continuation','recovery','kit']) {
  execFileSync(process.execPath, ['test-' + test + '.mjs'], {stdio:'inherit',timeout:150000})
}
