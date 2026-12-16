import { mkdir, writeFile, link, truncate } from 'node:fs/promises'
import { join } from 'node:path'
const [dest,mode] = process.argv.slice(2)
await mkdir(dest)
await writeFile(join(dest,'dense.txt'),'draft')
if (mode==='slow') {
  console.log('converting')
  setTimeout(()=>process.exit(1),15000)
} else {
  for (const name of ['dense.bin','experts.txt','experts.ascend']) await writeFile(join(dest,name),'draft')
  await truncate(join(dest,'experts.ascend'),452988928)
  await link(join(dest,'experts.ascend'),join(dest,'experts.bin'))
}
