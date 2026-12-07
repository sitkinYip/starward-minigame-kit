import { parseArgs } from 'node:util'
import type { ParseArgsOptionsConfig } from 'node:util'
import {
  formatCatalogSync, formatPublishedList, formatRegistrationDryRun, formatRegistrationResult, listPublishedGames,
  loadAdminApiUrl, loadAdminRegisterConfig, parsePublishedManifest, registerMinigameRelease, syncCatalogToAdmin,
} from './catalog.js'
import { checkTarget, defaultLimits, formatReport } from './check.js'
import { assertValidSlug, createPublishPlan, formatDryRun, loadPublishConfig, publishPlan } from './publish.js'
import { createOssAdapter } from './oss.js'

const help = `Starward 小游戏工具

用法
  starward-game check <target> [--json] [--max-file-mb <n>] [--max-total-mb <n>] [--max-files <n>]
  starward-game publish <target> --slug <slug> [--dry-run] [--force] [--register]
    [--name <显示名>] [--notes <版本说明>] [--no-latest] [--api-url <地址>] [--admin-account <账号>]
  starward-game list [--slug <slug>] [--json]
  starward-game sync-catalog [--slug <slug>] [--dry-run] [--json] [--api-url <地址>] [--admin-account <账号>]
  starward-game dev-host [--port <port>] [--url <gameUrl>]

发布、巡检和同步支持以下 OSS 选项。
  [--region <地域>] [--bucket <存储桶>] [--origin <源站>] [--prefix <前缀>] [--env-file <路径>]

<target> 可为构建目录或 ZIP 文件。使用 --dry-run 查看发布或登记计划。`

const checkOptions = {
  json: { type: 'boolean' }, 'max-file-mb': { type: 'string' }, 'max-total-mb': { type: 'string' }, 'max-files': { type: 'string' },
} satisfies ParseArgsOptionsConfig
const ossOptions = {
  region: { type: 'string' },
  bucket: { type: 'string' }, origin: { type: 'string' }, prefix: { type: 'string' }, 'env-file': { type: 'string' },
} satisfies ParseArgsOptionsConfig
const adminOptions = {
  'api-url': { type: 'string' }, 'admin-account': { type: 'string' },
} satisfies ParseArgsOptionsConfig
const publishOptions = {
  ...ossOptions, ...adminOptions, slug: { type: 'string' }, 'dry-run': { type: 'boolean' }, force: { type: 'boolean' },
  register: { type: 'boolean' }, name: { type: 'string' }, notes: { type: 'string' }, 'no-latest': { type: 'boolean' },
} satisfies ParseArgsOptionsConfig
const listOptions = { ...ossOptions, slug: { type: 'string' }, json: { type: 'boolean' } } satisfies ParseArgsOptionsConfig
const syncOptions = { ...listOptions, ...adminOptions, 'dry-run': { type: 'boolean' } } satisfies ParseArgsOptionsConfig
const hostOptions = { port: { type: 'string' }, url: { type: 'string' } } satisfies ParseArgsOptionsConfig

function argumentsFor<T extends ParseArgsOptionsConfig>(command: string, args: string[], options: T) {
  try { return parseArgs({ args, options, allowPositionals: true }) } catch {
    throw new Error(`${command} 参数无效，请运行 starward-game --help 查看用法。`)
  }
}

function requireTarget(positionals: string[]): string {
  if (positionals.length !== 1 || !positionals[0]) throw new Error('请输入一个构建目录或 .zip 文件路径。')
  return positionals[0]
}

function publishConfigFor(values: Partial<Record<keyof typeof ossOptions, string>>, environment: NodeJS.ProcessEnv) {
  const { region, bucket, origin, prefix, 'env-file': envFile } = values
  return loadPublishConfig({ region, bucket, origin, prefix, envFile }, environment)
}

function adminFlagsFor(values: Partial<Record<keyof typeof adminOptions | 'env-file', string>>) {
  return { apiUrl: values['api-url'], adminAccount: values['admin-account'], envFile: values['env-file'] }
}

async function openCatalog(
  values: Partial<Record<keyof typeof ossOptions | 'slug', string>>,
  positionals: string[],
  environment: NodeJS.ProcessEnv,
  createOss: typeof createOssAdapter,
) {
  if (positionals.length) throw new Error('请通过 --slug 指定小游戏标识。')
  if (values.slug !== undefined) assertValidSlug(values.slug)
  const config = await publishConfigFor(values, environment)
  return { config, oss: await createOss(config) }
}

function limit(value: string | undefined, fallback: number, name: string, scale = 1): number {
  if (value === undefined) return fallback
  const number = Number(value) * scale
  if (!Number.isFinite(number) || number < 1 || number > Number.MAX_SAFE_INTEGER || (scale === 1 && !Number.isInteger(number))) {
    throw new Error(`${name} 须为有效的正${scale === 1 ? '整数' : '数'}。`)
  }
  return Math.floor(number)
}

type CliOutput = { log(message: string): void; error(message: string): void }
export type CliDependencies = { createOssAdapter?: typeof createOssAdapter; fetch?: typeof fetch }
export async function runCli(args: string[], output: CliOutput = console, environment = process.env, dependencies: CliDependencies = {}): Promise<number> {
  const [command, ...rest] = args
  const createOss = dependencies.createOssAdapter ?? createOssAdapter
  try {
    if (!command || command === '--help' || command === '-h' || rest.includes('--help') || rest.includes('-h')) {
      output.log(help)
      return 0
    }
    if (command === 'check') {
      const { values, positionals } = argumentsFor(command, rest, checkOptions)
      const game = await checkTarget(requireTarget(positionals), {
        maxFileBytes: limit(values['max-file-mb'], defaultLimits.maxFileBytes, '--max-file-mb', 1024 ** 2),
        maxTotalBytes: limit(values['max-total-mb'], defaultLimits.maxTotalBytes, '--max-total-mb', 1024 ** 2),
        maxFiles: limit(values['max-files'], defaultLimits.maxFiles, '--max-files'),
      })
      output.log(values.json ? JSON.stringify(game.report, null, 2) : formatReport(game.report))
      return game.report.errors.length ? 1 : 0
    }
    if (command === 'publish') {
      const { values, positionals } = argumentsFor(command, rest, publishOptions)
      const game = await checkTarget(requireTarget(positionals))
      output.log(formatReport(game.report))
      if (game.report.errors.length) return 1
      if (!values.slug) throw new Error('请通过 --slug 指定小游戏标识。')
      const config = await publishConfigFor(values, environment)
      const plan = createPublishPlan(game, values.slug, config)
      const adminFlags = adminFlagsFor(values)
      const registration = { name: values.name, releaseNotes: values.notes, setAsLatest: !values['no-latest'] }
      if (values['dry-run']) {
        output.log(formatDryRun(plan, config))
        if (values.register) {
          const apiUrl = await loadAdminApiUrl(adminFlags, environment)
          output.log(formatRegistrationDryRun(apiUrl, plan.manifest, registration))
        }
        return 0
      }
      const admin = values.register ? await loadAdminRegisterConfig(adminFlags, environment) : undefined
      const oss = await createOss(config)
      const result = await publishPlan(plan, oss, values.force)
      output.log(result === 'exists' ? '此版本已发布' : '发布成功')
      const manifest = result === 'exists' && admin
        ? parsePublishedManifest(await oss.get(plan.manifestObject.key), plan.manifest)
        : plan.manifest
      output.log(`游戏入口 ${manifest.publicUrl}\n发布清单 ${manifest.manifestUrl}`)
      if (admin) {
        output.log(formatRegistrationResult(await registerMinigameRelease(admin, manifest, registration, dependencies.fetch)))
      }
      return 0
    }
    if (command === 'list') {
      const { values, positionals } = argumentsFor(command, rest, listOptions)
      const { config, oss } = await openCatalog(values, positionals, environment, createOss)
      const result = await listPublishedGames(config, oss, values.slug)
      output.log(values.json ? JSON.stringify(result, null, 2) : formatPublishedList(result))
      return 0
    }
    if (command === 'sync-catalog') {
      const { values, positionals } = argumentsFor(command, rest, syncOptions)
      const { config, oss } = await openCatalog(values, positionals, environment, createOss)
      const result = await syncCatalogToAdmin(config, oss, values['dry-run'] ? { slug: values.slug, dryRun: true } : {
        slug: values.slug, admin: await loadAdminRegisterConfig(adminFlagsFor(values), environment), fetch: dependencies.fetch,
      })
      output.log(values.json ? JSON.stringify(result, null, 2) : formatCatalogSync(result))
      return result.releases.some(({ error }) => error) ? 1 : 0
    }
    if (command === 'dev-host') {
      const { values, positionals } = argumentsFor(command, rest, hostOptions)
      const port = limit(values.port, 4321, '--port')
      if (port > 65535 || positionals.length) throw new Error('请指定 1 到 65535 之间的端口，并通过 --url 传入游戏地址。')
      const { startDevHost } = await import('./host/server.js')
      await startDevHost(port, values.url)
      output.log(`Starward 宿主沙箱已启动 http://127.0.0.1:${port}`)
      output.log(`加载已开启非空防盗链的 https://games.sitkin.top 线上包时，请访问 http://local.sitkin.top:${port}（需在 hosts 中配置 127.0.0.1 local.sitkin.top）。`)
      return 0
    }
    throw new Error('未知命令，请运行 starward-game --help 查看用法。')
  } catch (error) {
    output.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}
