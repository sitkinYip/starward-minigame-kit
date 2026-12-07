import { readFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'

export async function loadConfigVariables(envFile: string | undefined, environment: NodeJS.ProcessEnv) {
  const path = envFile ?? '.env.local'
  let local: NodeJS.Dict<string> = {}
  try {
    local = parseEnv(await readFile(path, 'utf8'))
  } catch (error) {
    if (envFile !== undefined || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`无法加载环境变量文件 ${path}。`)
    }
  }
  return (name: string) => environment[name] ?? local[name]
}
