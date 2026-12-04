import { readFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'
import { isValidGameSlug, PROTOCOL_VERSION } from '@starward/minigame-protocol'
import type { StarwardGameManifest } from '@starward/minigame-protocol'
import { ENTRY, MANIFEST } from './check.js'
import type { CheckedGame } from './check.js'

export type PublishConfig = {
  region: string; bucket: string; origin: string; prefix: string
  accessKeyId?: string; accessKeySecret?: string
}
type HeaderName = 'Content-Type' | 'Cache-Control' | 'Content-Disposition'
export type UploadObject = { key: string; bytes: Uint8Array; headers: Partial<Record<HeaderName, string>> }
export interface OssAdapter {
  head(key: string): Promise<boolean>
  put(object: UploadObject): Promise<void>
}
export type PublishPlan = {
  objectPrefix: string; entryUrl: string; manifestUrl: string; manifest: StarwardGameManifest
  assets: UploadObject[]; entry: UploadObject; manifestObject: UploadObject
}

const shortCache = 'public, max-age=300'
const immutableCache = 'public, max-age=31536000, immutable'

export async function loadPublishConfig(
  flags: Partial<Pick<PublishConfig, 'region' | 'bucket' | 'origin' | 'prefix'>> & { envFile?: string },
  environment: NodeJS.ProcessEnv = process.env,
): Promise<PublishConfig> {
  const envFile = flags.envFile ?? '.env.local'
  let local: NodeJS.Dict<string> = {}
  try { local = parseEnv(await readFile(envFile, 'utf8')) } catch (error) {
    if (flags.envFile !== undefined || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`无法加载环境变量文件 ${envFile}。`)
  }
  const variable = (name: string) => environment[name] ?? local[name]
  const region = flags.region ?? variable('OSS_REGION') ?? 'oss-cn-heyuan'
  const bucket = flags.bucket ?? variable('OSS_BUCKET') ?? 'sitkin-games'
  const origin = flags.origin ?? variable('OSS_PUBLIC_ORIGIN') ?? 'https://games.sitkin.top'
  const prefix = (flags.prefix ?? variable('OSS_PREFIX') ?? 'minigames').replace(/^\/+|\/+$/g, '')
  let url: URL
  try { url = new URL(origin) } catch { throw new Error('公网域名须为有效的 HTTP 或 HTTPS 源站地址。') }
  if (!['https:', 'http:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('公网域名须为有效的 HTTP 或 HTTPS 源站地址，且只能包含协议、域名和端口。')
  }
  if (!prefix || prefix.split('/').some((part) => !part || part === '.' || part === '..' || /[\\\x00-\x20\x7f]/.test(part))) {
    throw new Error('OSS 对象前缀包含非法路径段。')
  }
  if (!region.trim() || !bucket.trim()) throw new Error('OSS 地域和 Bucket 不能为空。')
  return { region, bucket, origin: url.origin, prefix, accessKeyId: variable('OSS_ACCESS_KEY_ID'), accessKeySecret: variable('OSS_ACCESS_KEY_SECRET') }
}

export function createPublishPlan(game: CheckedGame, slug: string, config: PublishConfig, now = new Date()): PublishPlan {
  const { report } = game
  if (report.errors.length || !report.versionHash) throw new Error('请先修复体检错误。')
  if (!isValidGameSlug(slug)) throw new Error('slug 须为 2–48 个小写字母、数字或连字符，并以小写字母或数字开头。')
  const objectPrefix = `${config.prefix}/${slug}/${report.versionHash}/`
  const url = (key: string) => `${config.origin}/${key.split('/').map(encodeURIComponent).join('/')}`
  const entryUrl = url(objectPrefix + ENTRY)
  const manifestUrl = url(objectPrefix + MANIFEST)
  const manifest: StarwardGameManifest = {
    schemaVersion: 1, slug, versionHash: report.versionHash, entry: ENTRY, protocolVersion: PROTOCOL_VERSION,
    fileCount: report.fileCount, totalBytes: report.totalBytes, createdAt: now.toISOString(), publicUrl: entryUrl,
    manifestUrl, files: report.files,
  }
  const assets: UploadObject[] = []
  let entry: UploadObject | undefined
  for (const file of game.files) {
    const isEntry = file.path === ENTRY
    const object: UploadObject = {
      key: objectPrefix + file.path, bytes: file.bytes,
      headers: { 'Content-Type': file.contentType, 'Cache-Control': isEntry ? shortCache : immutableCache },
    }
    if (isEntry) {
      object.headers['Content-Disposition'] = 'inline'
      entry = object
    } else assets.push(object)
  }
  if (!entry) throw new Error('发布根目录缺少 index.html。')
  const manifestObject: UploadObject = {
    key: objectPrefix + MANIFEST, bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': shortCache },
  }
  return { objectPrefix, entryUrl, manifestUrl, manifest, assets, entry, manifestObject }
}

export function formatDryRun(plan: PublishPlan, config: PublishConfig): string {
  const lines = [`发布预演 · ${config.bucket}（${config.region}）`, `对象前缀 ${plan.objectPrefix}`]
  for (const object of [...plan.assets, plan.entry, plan.manifestObject]) {
    lines.push(`  ${object.key}`)
    for (const [header, value] of Object.entries(object.headers)) lines.push(`    ${header}: ${value}`)
  }
  lines.push(`游戏入口 ${plan.entryUrl}`, `发布清单 ${plan.manifestUrl}`)
  return lines.join('\n')
}

export async function publishPlan(plan: PublishPlan, oss: OssAdapter, force = false): Promise<'published' | 'exists'> {
  const exists = await oss.head(plan.manifestObject.key)
  if (exists && !force) return 'exists'
  for (let start = 0; start < plan.assets.length; start += 4) {
    const results = await Promise.allSettled(plan.assets.slice(start, start + 4).map(async (object) => oss.put(object)))
    const failure = results.find((result) => result.status === 'rejected')
    if (failure) throw failure.reason
  }
  await oss.put(plan.entry)
  await oss.put(plan.manifestObject)
  return 'published'
}
