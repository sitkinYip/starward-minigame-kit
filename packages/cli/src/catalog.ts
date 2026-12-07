import { randomUUID } from 'node:crypto'
import { isRecord, PROTOCOL_VERSION } from '@starward/minigame-protocol'
import type { StarwardGameManifest } from '@starward/minigame-protocol'
import { loadConfigVariables } from './config.js'
import { assertValidSlug } from './publish.js'
import type { OssCatalogAdapter, PublishConfig } from './publish.js'

export type PublishedRelease = Pick<StarwardGameManifest,
  'schemaVersion' | 'slug' | 'versionHash' | 'publicUrl' | 'manifestUrl' | 'protocolVersion' | 'fileCount' | 'totalBytes' | 'createdAt'>
export type PublishedList = {
  releases: PublishedRelease[]
  warnings: Array<{ key: string; message: string }>
}

function isPublicUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https?:\/\/[^/@]/i.test(value) || /[\x00-\x20\x7f\\?#]/.test(value)) return false
  const url = URL.parse(value)
  return url !== null && !url.username && !url.password
}

function isPublishedAt(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return false
  const day = value.slice(0, 10)
  return Number.isFinite(Date.parse(value)) && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day
}

const invalidField = (field: string) => new Error(`清单字段 ${field} 无效。`)

export function parsePublishedManifest(bytes: Uint8Array, expected: Pick<PublishedRelease, 'slug' | 'versionHash'>): PublishedRelease {
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('清单不是有效的 UTF-8 JSON。')
  }
  if (!isRecord(value)) throw new Error('清单须为 JSON 对象。')
  const { schemaVersion, slug, versionHash, publicUrl, manifestUrl, protocolVersion, fileCount, totalBytes, createdAt } = value
  if (schemaVersion !== 1) throw invalidField('schemaVersion')
  if (slug !== expected.slug) throw invalidField('slug')
  if (versionHash !== expected.versionHash) throw invalidField('versionHash')
  if (!isPublicUrl(publicUrl)) throw invalidField('publicUrl')
  if (!isPublicUrl(manifestUrl)) throw invalidField('manifestUrl')
  if (protocolVersion !== PROTOCOL_VERSION) throw invalidField('protocolVersion')
  if (typeof fileCount !== 'number' || !Number.isSafeInteger(fileCount) || fileCount < 1) throw invalidField('fileCount')
  if (typeof totalBytes !== 'number' || !Number.isSafeInteger(totalBytes) || totalBytes < 0) throw invalidField('totalBytes')
  if (!isPublishedAt(createdAt)) throw invalidField('createdAt')
  return { schemaVersion, slug, versionHash, publicUrl, manifestUrl, protocolVersion, fileCount, totalBytes, createdAt }
}

function compareSlug(a: PublishedRelease, b: PublishedRelease): number {
  if (a.slug === b.slug) return 0
  return a.slug < b.slug ? -1 : 1
}

function compareTime(a: PublishedRelease, b: PublishedRelease): number {
  return Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.versionHash.localeCompare(b.versionHash)
}

export async function listPublishedGames(config: PublishConfig, oss: OssCatalogAdapter, slug?: string): Promise<PublishedList> {
  if (slug !== undefined) assertValidSlug(slug)
  const scanPrefix = `${config.prefix}/${slug === undefined ? '' : `${slug}/`}`
  const escapedPrefix = config.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const manifestPath = new RegExp(`^${escapedPrefix}/([a-z0-9][a-z0-9-]{1,47})/([a-f0-9]{10})/starward-game\\.json$`)
  const matches = [...new Set(await oss.list(scanPrefix))].flatMap((key) => {
    if (!key.startsWith(scanPrefix)) return []
    const match = manifestPath.exec(key)
    return match ? [{ key, slug: match[1]!, versionHash: match[2]! }] : []
  })
  const releases: PublishedRelease[] = []
  const warnings: PublishedList['warnings'] = []
  for (let start = 0; start < matches.length; start += 4) {
    const batch = await Promise.all(matches.slice(start, start + 4).map(async (match) => {
      const bytes = await oss.get(match.key)
      try {
        return { release: parsePublishedManifest(bytes, match) }
      } catch (error) {
        const message = error instanceof Error ? error.message : '无法解析清单。'
        return { warning: { key: match.key, message } }
      }
    }))
    for (const { release, warning } of batch) {
      if (release) releases.push(release)
      if (warning) warnings.push(warning)
    }
  }
  releases.sort((a, b) => compareSlug(a, b) || compareTime(b, a))
  return { releases, warnings }
}

function formatBytes(bytes: number): string {
  const units = ['KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let size = bytes
  let unit = '字节'
  for (const next of units) {
    if (size < 1024) break
    size /= 1024
    unit = next
  }
  return `${unit === '字节' ? size : size.toFixed(2)} ${unit}`
}

function formatRelease(release: PublishedRelease): string {
  return `  ${release.slug}  ${release.versionHash}  ${release.createdAt}  ${release.fileCount} 个文件 / ${formatBytes(release.totalBytes)}  ${release.publicUrl}`
}

function formatWarnings(warnings: PublishedList['warnings']): string[] {
  return warnings.map(({ key, message }) => `警告 ${key} · ${message}`)
}

export function formatPublishedList({ releases, warnings }: PublishedList): string {
  return [
    `已发布版本 ${releases.length} 条`,
    ...releases.map(formatRelease),
    ...formatWarnings(warnings),
  ].join('\n')
}

const authPath = '/api/collections/game_admins/auth-with-password'
const registerPath = '/api/questions/v1/admin/minigames/releases'

export type AdminRegisterConfig = { apiUrl: string; account: string; password: string }
type AdminRegisterFlags = { apiUrl?: string; adminAccount?: string; envFile?: string }
export type RegistrationOptions = { name?: string; releaseNotes?: string; setAsLatest?: boolean }
export type RegistrationResult = {
  existed: boolean
  minigame: { slug: string; name: string; latestVersionHash: string | null }
  release: { versionHash: string; entryUrl: string }
}

function normalizeApiUrl(value = 'https://api.sitkin.top'): string {
  const url = URL.parse(value)
  if (!url || !/^https?:\/\/[^/?#\\@\s\x00-\x1f\x7f]+\/?$/i.test(value)) {
    throw new Error('后台 API 地址须为有效的 HTTP 或 HTTPS 源站地址，且只能包含协议、域名和端口。')
  }
  return url.origin
}

export async function loadAdminApiUrl(flags: Pick<AdminRegisterFlags, 'apiUrl' | 'envFile'>, environment = process.env): Promise<string> {
  const variable = await loadConfigVariables(flags.envFile, environment)
  return normalizeApiUrl(flags.apiUrl ?? variable('STARWARD_ADMIN_API_URL'))
}

export async function loadAdminRegisterConfig(flags: AdminRegisterFlags, environment = process.env): Promise<AdminRegisterConfig> {
  const variable = await loadConfigVariables(flags.envFile, environment)
  const apiUrl = normalizeApiUrl(flags.apiUrl ?? variable('STARWARD_ADMIN_API_URL'))
  const account = (flags.adminAccount ?? variable('STARWARD_ADMIN_ACCOUNT'))?.trim()
  const password = variable('STARWARD_ADMIN_PASSWORD')
  if (!account || !password?.trim()) {
    throw new Error('缺少后台管理员凭据。请在 .env.local 或环境变量中配置 STARWARD_ADMIN_ACCOUNT 和 STARWARD_ADMIN_PASSWORD。')
  }
  return { apiUrl, account, password }
}

function registrationBody(manifest: PublishedRelease, { name, releaseNotes, setAsLatest = true }: RegistrationOptions) {
  const prefix = 'cli-register:'
  const suffix = `:${manifest.versionHash}:${randomUUID()}`
  const slug = manifest.slug.slice(0, 100 - prefix.length - suffix.length)
  return {
    requestId: `${prefix}${slug}${suffix}`,
    entryUrl: manifest.publicUrl,
    ...(name ? { name } : {}),
    ...(releaseNotes ? { releaseNotes } : {}),
    protocolVersion: manifest.protocolVersion,
    fileCount: manifest.fileCount,
    totalBytes: manifest.totalBytes,
    publishedAt: manifest.createdAt,
    setAsLatest,
  }
}

export function formatRegistrationDryRun(apiUrl: string, manifest: PublishedRelease, options: RegistrationOptions): string {
  return [
    '后台登记预演',
    `认证接口 POST ${apiUrl}${authPath}`,
    `登记接口 POST ${apiUrl}${registerPath}`,
    JSON.stringify(registrationBody(manifest, options), null, 2),
  ].join('\n')
}

export function formatRegistrationResult(result: RegistrationResult): string {
  const recommended = result.minigame.latestVersionHash === result.release.versionHash
  return `后台登记成功 · ${result.existed ? '已更新现有版本' : '已新建版本'}\n所属游戏 ${result.minigame.name || result.minigame.slug}（${result.minigame.slug}）\n推荐版本 ${recommended ? '是' : '否'}`
}

async function postAdminJson(fetcher: typeof fetch, url: string, body: object, action: string, token?: string): Promise<Response> {
  try {
    return await fetcher(url, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(token === undefined ? {} : { Authorization: token }) },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error(`后台${action}请求失败，请检查后台地址和网络。`)
  }
}

async function authenticateAdmin(config: AdminRegisterConfig, fetcher: typeof fetch): Promise<string> {
  const response = await postAdminJson(fetcher, config.apiUrl + authPath, { identity: config.account, password: config.password }, '管理员认证')
  if (response.status === 401 || response.status === 403) {
    throw new Error(`后台管理员认证失败（HTTP ${response.status}），请检查管理员账号、密码和权限。`)
  }
  if (!response.ok) throw new Error(`后台管理员认证失败（HTTP ${response.status}）。`)
  const value: unknown = await response.json().catch(() => null)
  if (!isRecord(value) || typeof value.token !== 'string' || !value.token.trim()) {
    throw new Error('后台管理员认证响应缺少有效令牌。')
  }
  return value.token
}

async function registerRelease(apiUrl: string, token: string, manifest: PublishedRelease, options: RegistrationOptions, fetcher: typeof fetch): Promise<RegistrationResult> {
  const response = await postAdminJson(fetcher, apiUrl + registerPath, registrationBody(manifest, options), '版本登记', token)
  if (!response.ok) {
    if (response.status === 404 || response.status === 409) {
      const hint = await response.text().catch(() => '')
      const migrationHint = /(?:未|还没|请先)[^。"\r\n]{0,12}迁移|(?:minigames?|catalog)[ _-][a-z _-]*(?:not[ _-]migrated|migration[ _-](?:required|missing))/i
      if (migrationHint.test(hint)) {
        throw new Error('后台小游戏库尚未迁移，请先完成小游戏库迁移后重试。')
      }
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(`后台版本登记失败（HTTP ${response.status}），请检查管理员的版本登记权限。`)
    }
    throw new Error(`后台版本登记失败（HTTP ${response.status}）。`)
  }
  const value: unknown = await response.json().catch(() => null)
  if (!isRecord(value) || typeof value.existed !== 'boolean' || !isRecord(value.minigame) || !isRecord(value.release)) {
    throw new Error('后台版本登记响应格式无效。')
  }
  const { existed, minigame: { slug, name, latestVersionHash }, release: { versionHash, entryUrl } } = value
  if (slug !== manifest.slug || typeof name !== 'string' || (latestVersionHash !== null && typeof latestVersionHash !== 'string')
    || versionHash !== manifest.versionHash || !isPublicUrl(entryUrl)) {
    throw new Error('后台版本登记响应格式无效。')
  }
  return { existed, minigame: { slug, name, latestVersionHash }, release: { versionHash, entryUrl } }
}

export async function registerMinigameRelease(config: AdminRegisterConfig, manifest: PublishedRelease, options: RegistrationOptions = {}, fetcher: typeof fetch = fetch): Promise<RegistrationResult> {
  return registerRelease(config.apiUrl, await authenticateAdmin(config, fetcher), manifest, options, fetcher)
}

type SyncCatalogOptions = { slug?: string } & (
  { dryRun: true } | { dryRun?: false; admin: AdminRegisterConfig; fetch?: typeof fetch }
)
type CatalogSyncRelease = PublishedRelease & { setAsLatest: boolean; registration?: RegistrationResult; error?: string }
export type CatalogSyncResult = { dryRun: boolean; releases: CatalogSyncRelease[]; warnings: PublishedList['warnings'] }

export async function syncCatalogToAdmin(config: PublishConfig, oss: OssCatalogAdapter, options: SyncCatalogOptions): Promise<CatalogSyncResult> {
  const { releases, warnings } = await listPublishedGames(config, oss, options.slug)
  releases.sort((a, b) => compareSlug(a, b) || compareTime(a, b))
  const planned: CatalogSyncRelease[] = releases.map((release, index) => ({
    ...release, setAsLatest: releases[index + 1]?.slug !== release.slug,
  }))
  const result = { dryRun: options.dryRun === true, releases: planned, warnings }
  if (options.dryRun || !planned.length) return result

  const fetcher = options.fetch ?? fetch
  const token = await authenticateAdmin(options.admin, fetcher)
  for (const release of planned) {
    try {
      release.registration = await registerRelease(options.admin.apiUrl, token, release, { setAsLatest: release.setAsLatest }, fetcher)
    } catch (error) {
      release.error = error instanceof Error ? error.message : '后台版本登记失败。'
    }
  }
  return result
}

export function formatCatalogSync({ dryRun, releases, warnings }: CatalogSyncResult): string {
  return [
    `${dryRun ? '历史版本登记预演' : '历史版本登记结果'} ${releases.length} 条`,
    ...releases.map((release) => {
      const planned = `${formatRelease(release)}  计划设为推荐 ${release.setAsLatest ? '是' : '否'}`
      if (dryRun) return planned
      return `${planned}  ${release.error ?? (release.registration?.existed ? '已存在并更新' : '已新建')}`
    }),
    ...formatWarnings(warnings),
  ].join('\n')
}
