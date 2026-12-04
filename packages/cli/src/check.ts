import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { unzipSync } from 'fflate'
import type { UnzipFileFilter } from 'fflate'
import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import type { StarwardGameManifest } from '@starward/minigame-protocol'

const MiB = 1024 * 1024
export const ENTRY = 'index.html'
export const MANIFEST = 'starward-game.json'
export const defaultLimits = { maxFileBytes: 10 * MiB, maxTotalBytes: 30 * MiB, maxFiles: 400 }
type Limits = typeof defaultLimits
type FileInfo = StarwardGameManifest['files'][number]
export type GameFile = FileInfo & { bytes: Uint8Array }
type Issue = { code: string; message: string; path?: string }
export type CheckReport = {
  target: string; versionHash: string | null; fileCount: number; totalBytes: number; strippedDirectory: string | null
  errors: Issue[]; warnings: Issue[]; files: FileInfo[]
}
export type CheckedGame = { report: CheckReport; files: GameFile[] }
type SourceFile = { path: string; size: number; read(): Promise<Uint8Array> }

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.flac': 'audio/flac', '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
}

export function getContentType(path: string): string {
  return mime[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

function addIssue(issues: Issue[], code: string, message: string, path?: string) {
  issues.push(path === undefined ? { code, message } : { code, message, path })
}

function safeSegments(path: string): string[] | null {
  if (/^[a-z]:/i.test(path) || /[\\\x00-\x1f\x7f]/.test(path)) return null
  const segments = path.split('/')
  return segments.every((segment) => segment && segment !== '.' && segment !== '..') ? segments : null
}

function isMetadata(segments: string[]): boolean {
  return segments.some((segment) => segment === '__MACOSX' || segment === '.DS_Store')
}

function addSize(report: CheckReport, limits: Limits, path: string, size: number) {
  report.fileCount += 1
  report.totalBytes += size
  if (size > limits.maxFileBytes) addIssue(report.errors, 'FILE_TOO_LARGE', `单文件超过 ${limits.maxFileBytes / MiB} MB。`, path)
}

function checkTotals(report: CheckReport, limits: Limits) {
  if (report.fileCount > limits.maxFiles) addIssue(report.errors, 'TOO_MANY_FILES', `文件数超过 ${limits.maxFiles}。`)
  if (report.totalBytes > limits.maxTotalBytes) addIssue(report.errors, 'TOTAL_TOO_LARGE', `总体积超过 ${limits.maxTotalBytes / MiB} MB。`)
}

function checkFileName(path: string, report: CheckReport) {
  if (path.split('/').some((name) => /^(?:\.env|id_rsa)|\.(?:pem|key)$/i.test(name))) {
    addIssue(report.errors, 'SENSITIVE_FILE', '发现疑似环境变量或凭据文件，请移出发布目录。', path)
  }
  if (path === MANIFEST) addIssue(report.errors, 'MANIFEST_RESERVED', '此清单由发布命令生成，请从构建产物中移除。', path)
}

async function directoryFiles(root: string, report: CheckReport, limits: Limits): Promise<SourceFile[]> {
  const files: SourceFile[] = []
  async function walk(directory: string, prefix: string): Promise<void> {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = prefix + item.name
      const segments = safeSegments(path)
      if (!segments) { addIssue(report.errors, 'UNSAFE_PATH', '文件路径包含非法字符或路径段。', path); continue }
      if (isMetadata(segments)) continue
      const absolute = join(directory, item.name)
      if (item.isDirectory()) await walk(absolute, `${path}/`)
      else if (item.isFile()) {
        const { size } = await lstat(absolute)
        addSize(report, limits, path, size)
        files.push({ path, size, read: () => readFile(absolute) })
      } else addIssue(report.errors, 'UNSAFE_FILE', '发布目录只支持普通文件和目录。', path)
    }
  }
  await walk(root, '')
  checkTotals(report, limits)
  return files
}

async function zipFiles(target: string, report: CheckReport, limits: Limits): Promise<SourceFile[]> {
  const archive = await readFile(target)
  const extract = (filter: UnzipFileFilter) => {
    try { return unzipSync(archive, { filter }) } catch { throw new Error('ZIP 已损坏或使用了不支持的压缩格式。') }
  }
  const sizes = new Map<string, number>()
  const inspect = (name: string, originalSize: number) => {
    const directory = name.endsWith('/')
    const segments = safeSegments(directory ? name.slice(0, -1) : name)
    if (!segments) { addIssue(report.errors, 'UNSAFE_ZIP_PATH', '压缩包条目包含非法路径，已拦截。', name); return }
    if (directory || isMetadata(segments)) return
    if (sizes.has(name)) { addIssue(report.errors, 'DUPLICATE_ZIP_PATH', '压缩包含重名文件。', name); return }
    sizes.set(name, originalSize)
    addSize(report, limits, name, originalSize)
  }

  // 先读取中央目录元数据，再按限额解压有效文件。
  extract(({ name, originalSize }) => { inspect(name, originalSize); return false })
  checkTotals(report, limits)
  const names = [...sizes.keys()]
  const top = names[0]?.split('/')[0]
  if (top && names.every((name) => name.startsWith(`${top}/`))) report.strippedDirectory = top
  const offset = report.strippedDirectory ? report.strippedDirectory.length + 1 : 0
  for (const name of names) checkFileName(name.slice(offset), report)
  if (!names.some((name) => name.slice(offset) === ENTRY)) addIssue(report.errors, 'MISSING_ENTRY', '发布根目录缺少 index.html。')
  if (report.errors.length) return []

  const entries = extract(({ name }) => sizes.has(name))
  return names.map((name) => {
    const size = sizes.get(name)!
    const bytes = Object.hasOwn(entries, name) ? entries[name] : undefined
    if (!bytes || bytes.byteLength !== size) throw new Error('压缩包的文件大小与目录记录不一致。')
    return { path: name.slice(offset), size, read: async () => bytes }
  })
}

const externalUrl = /^(?:https?:)?\/\//i
const rootUrl = /^\/(?!\/)/
const srcsetUrls = /(?:^|,\s*)((?:data:[^\s]+|[^\s,]+))(?:\s+[^,]+)?/gi
const nonPackageUrl = /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i
const referrerResourceTags = new Set(['script', 'link', 'img', 'iframe', 'source', 'audio', 'video'])

function inspectCss(css: string, found: (url: string) => void) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const references = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi
  for (const match of source.matchAll(references)) found(match.slice(1).find((part) => part !== undefined) ?? '')
}

function inspectHtml(
  html: string,
  onReference: (url: string, warnExternal: boolean) => void,
  onReferrerError: (message: string) => void,
): boolean {
  let hasViewport = false
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ('tagName' in node) {
      const { tagName, attrs } = node
      const attr = (name: string) => attrs.find((item) => item.name === name)?.value.trim() ?? ''
      if (tagName === 'meta') {
        const name = attr('name').toLowerCase()
        const content = attr('content').toLowerCase()
        if (name === 'viewport') hasViewport = true
        if (name === 'referrer' && (content === 'no-referrer' || content === 'never')) {
          onReferrerError('禁止设置 no-referrer，否则子资源请求会因空 Referer 被 games.sitkin.top 防盗链拦截。')
        }
      }
      const disablesReferrer = referrerResourceTags.has(tagName) && attr('referrerpolicy').toLowerCase() === 'no-referrer'
      let hasLocalResource = false
      const resource = (url: string, warnExternal: boolean) => {
        onReference(url, warnExternal)
        if (disablesReferrer && url && !nonPackageUrl.test(url)) hasLocalResource = true
      }
      if (['script', 'img', 'source', 'audio', 'video', 'track', 'input', 'iframe', 'embed'].includes(tagName)) resource(attr('src'), tagName === 'script')
      if (['link', 'base', 'image', 'use'].includes(tagName)) {
        const type = `${attr('rel')} ${attr('as')}`.toLowerCase().split(/\s+/)
        const preloaded = type.some((name) => ['stylesheet', 'modulepreload', 'script', 'style', 'font'].includes(name))
        resource(attr('href'), tagName === 'link' && preloaded)
      }
      if (tagName === 'object') onReference(attr('data'), false)
      if (tagName === 'video') resource(attr('poster'), false)
      for (const match of attr('srcset').matchAll(srcsetUrls)) resource(match[1] ?? '', false)
      if (hasLocalResource) {
        onReferrerError('禁止对同源静态资源设置 no-referrer，否则资源请求会因空 Referer 被 games.sitkin.top 防盗链拦截。')
      }
      inspectCss(attr('style'), (url) => onReference(url, true))
      if (tagName === 'style') {
        const css = node.childNodes.map((child) => 'value' in child ? child.value : '').join('')
        inspectCss(css, (url) => onReference(url, true))
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child)
    if ('content' in node) visit(node.content)
  }
  visit(parse(html))
  return hasViewport
}

function inspectText(files: GameFile[], report: CheckReport) {
  const decoder = new TextDecoder()
  let hasSdk = false
  for (const file of files) {
    const extension = extname(file.path).toLowerCase()
    if (!['.html', '.htm', '.js', '.mjs', '.cjs', '.css'].includes(extension)) continue
    const source = decoder.decode(file.bytes)
    if (extension !== '.css' && /StarwardGame|starward:connect|starward:boot/.test(source)) hasSdk = true
    const seen = new Set<string>()
    const reference = (rawUrl: string, warnExternal: boolean) => {
      const url = rawUrl.trim()
      if (((warnExternal && externalUrl.test(url)) || url.startsWith('//')) && !seen.has(url)) {
        seen.add(url)
        addIssue(report.warnings, 'EXTERNAL_RESOURCE', `外链 ${url} 可能受国内网络或未来严格的 CSP 限制。`, file.path)
      }
      if (file.path === ENTRY && rootUrl.test(url)) {
        addIssue(report.errors, 'ROOT_ABSOLUTE_URL', `发现站点根路径 ${url}，请配置 Vite base: './' 或改用相对路径。`, file.path)
      }
    }
    if (extension === '.css') inspectCss(source, (url) => reference(url, true))
    if (extension === '.html' || extension === '.htm') {
      const hasViewport = inspectHtml(source, reference, (message) => addIssue(report.errors, 'NO_REFERRER_POLICY', message, file.path))
      if (file.path === ENTRY && !hasViewport) addIssue(report.warnings, 'MISSING_VIEWPORT', '请添加 viewport meta 标签以适配移动端。', ENTRY)
    }
  }
  if (!hasSdk) addIssue(report.warnings, 'SDK_NOT_DETECTED', '未检测到 Starward 协议特征，请确认已接入 SDK。')
}

export async function checkTarget(target: string, limits: Limits = defaultLimits): Promise<CheckedGame> {
  const report: CheckReport = { target, versionHash: null, strippedDirectory: null, fileCount: 0, totalBytes: 0, errors: [], warnings: [], files: [] }
  const files: GameFile[] = []
  try {
    const stat = await lstat(target)
    let sources: SourceFile[]
    if (stat.isDirectory()) {
      sources = await directoryFiles(target, report, limits)
      for (const source of sources) checkFileName(source.path, report)
      if (!sources.some((source) => source.path === ENTRY)) addIssue(report.errors, 'MISSING_ENTRY', '发布根目录缺少 index.html。')
    } else if (stat.isFile() && extname(target).toLowerCase() === '.zip') sources = await zipFiles(target, report, limits)
    else {
      addIssue(report.errors, 'INVALID_TARGET', '请选择构建目录或 .zip 文件。')
      return { report, files }
    }
    if (report.errors.length === 0) {
      sources.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
      const hash = createHash('sha256')
      for (const source of sources) {
        const bytes = await source.read()
        if (bytes.byteLength !== source.size) throw new Error('文件大小在体检过程中发生变化。')
        const sha256 = createHash('sha256').update(bytes).digest('hex')
        files.push({ path: source.path, size: source.size, contentType: getContentType(source.path), sha256, bytes })
        hash.update(source.path).update('\0').update(sha256)
      }
      report.versionHash = hash.digest('hex').slice(0, 10)
      report.files = files.map(({ bytes: _bytes, ...info }) => info)
      inspectText(files, report)
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const detail = code === 'ENOENT' ? '找不到目标文件' : code === 'EACCES' || code === 'EPERM' ? '没有读取权限'
      : code ? `文件系统错误 ${code}` : error instanceof Error ? error.message : '未知读取错误'
    addIssue(report.errors, 'READ_FAILED', `无法读取发布目标（${detail}）。`)
  }
  return { report, files }
}

export function formatReport(report: CheckReport): string {
  const lines = [`体检目标 ${report.target}`, `文件 ${report.fileCount} 个，共 ${report.totalBytes} 字节`]
  if (report.strippedDirectory) lines.push(`已剥离压缩包顶层目录 ${report.strippedDirectory}/`)
  if (report.versionHash) lines.push(`版本哈希 ${report.versionHash}`)
  for (const [label, items] of [['错误', report.errors], ['警告', report.warnings]] as const) {
    for (const issue of items) lines.push(`[${label}] ${issue.path ? `${issue.path} · ` : ''}${issue.message}`)
  }
  lines.push(`体检结果 ${report.errors.length} 个错误，${report.warnings.length} 个警告`)
  return lines.join('\n')
}
