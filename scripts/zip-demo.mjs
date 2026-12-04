import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const rootDir = fileURLToPath(new URL('../examples/star-pulse/dist', import.meta.url))
const files = await readdir(rootDir, { recursive: true, withFileTypes: true })
const entries = await Promise.all(files.filter((file) => file.isFile()).map(async (file) => {
  const fullPath = join(file.parentPath, file.name)
  const relPath = relative(rootDir, fullPath).split(sep).join('/')
  return [`dist/${relPath}`, await readFile(fullPath)]
}))
if (!entries.some(([name]) => name === 'dist/index.html')) throw new Error('找不到示例入口，请先运行 pnpm build:demo。')
await writeFile(new URL('../examples/star-pulse/dist.zip', import.meta.url), zipSync(Object.fromEntries(entries)))
console.log('已生成 examples/star-pulse/dist.zip')
