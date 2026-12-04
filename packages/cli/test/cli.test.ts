import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkTarget, getContentType } from '../src/check.js'
import { runCli } from '../src/cli.js'
import { createDevHostServer } from '../src/host/server.js'
import { createPublishPlan, loadPublishConfig, publishPlan } from '../src/publish.js'
import type { OssAdapter } from '../src/publish.js'

let root: string
let dist: string
const entry = '<!doctype html><meta name="viewport" content="width=device-width"><script src="./assets/sdk.js"></script>'
const sdk = 'const feature = "starward:connect"'
const hash = (input: string) => createHash('sha256').update(input).digest('hex')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'starward-test-'))
  dist = join(root, 'dist')
  await mkdir(dist)
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function writeSite(files: Record<string, string> = { 'index.html': entry, 'assets/sdk.js': sdk }) {
  for (const [path, contents] of Object.entries(files)) {
    const absolute = join(dist, path)
    await mkdir(dirname(absolute), { recursive: true })
    await writeFile(absolute, contents)
  }
  return dist
}

async function writeZip(files: Record<string, string>) {
  const target = join(root, 'site.zip')
  await writeFile(target, zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)]))))
  return target
}

const issueCodes = (issues: Array<{ code: string }>) => issues.map((issue) => issue.code)

describe('构建产物体检', () => {
  it('使用确定性短哈希并让目录与剥平后的 ZIP 结果一致', async () => {
    const directory = await checkTarget(await writeSite())
    const archived = await checkTarget(await writeZip({
      'dist/index.html': entry, 'dist/assets/sdk.js': sdk, 'dist/empty/': '', '__MACOSX/info': '', 'dist/.DS_Store': '',
    }))
    const expected = hash(`assets/sdk.js\0${hash(sdk)}index.html\0${hash(entry)}`).slice(0, 10)
    for (const { report } of [directory, archived]) {
      expect(report.errors).toEqual([])
      expect(report.warnings).toEqual([])
      expect(report.fileCount).toBe(2)
      expect(report.versionHash).toBe(expected)
      expect(report.files.map(({ path }) => path)).toEqual(['assets/sdk.js', 'index.html'])
    }
    expect(archived.report.strippedDirectory).toBe('dist')
    await writeSite({ 'assets/sdk.js': `${sdk}\n` })
    expect((await checkTarget(dist)).report.versionHash).not.toBe(expected)
  })

  it.each(['../x', '/absolute', 'C:/absolute', 'dist\\escape.js', 'sub/../x', 'a//b'])('拦截 Zip Slip 路径 %s', async (path) => {
    const { report } = await checkTarget(await writeZip({ 'index.html': entry, [path]: 'x' }))
    expect(issueCodes(report.errors)).toContain('UNSAFE_ZIP_PATH')
    expect(report.versionHash).toBeNull()
  })

  it('目录和 ZIP 缺少根入口时返回错误', async () => {
    for (const target of [await writeSite({ 'assets/sdk.js': sdk }), await writeZip({ 'assets/sdk.js': sdk })]) {
      expect(issueCodes((await checkTarget(target)).report.errors)).toContain('MISSING_ENTRY')
    }
  })

  it('拒绝敏感文件、生成清单冲突和目录符号链接', async () => {
    await writeSite({ 'index.html': entry, '.env.local': '', 'assets/signing.PEM': '', 'assets/id_rsa.pub': '', 'x.key': '', 'starward-game.json': '{}' })
    await symlink(join(dist, 'index.html'), join(dist, 'linked.html'))
    const { report } = await checkTarget(dist)
    expect(report.errors.filter(({ code }) => code === 'SENSITIVE_FILE')).toHaveLength(4)
    expect(issueCodes(report.errors)).toEqual(expect.arrayContaining(['MANIFEST_RESERVED', 'UNSAFE_FILE']))
    const zip = await writeZip({ 'dist/index.html': entry, 'dist/.env': '' })
    expect(issueCodes((await checkTarget(zip)).report.errors)).toContain('SENSITIVE_FILE')
  })

  it('区分根绝对路径、外链引用和 HTML 注释', async () => {
    const { report } = await checkTarget(await writeSite({
      'index.html': `<script SRC=/assets/main.js></script><img srcset="./tiny.png 1x, /large.png 2x">
        <link href='//cdn.example.test/type.css' rel='stylesheet'><script src='https://cdn.example.test/main.js'></script>
        <!-- <script src="/comment.js"></script> -->`,
      'assets/theme.css': '@font-face { src: url("https://cdn.example.test/font.woff2") }',
    }))
    expect(report.errors).toHaveLength(2)
    expect(report.errors.every(({ message }) => message.includes("base: './'"))).toBe(true)
    expect(report.warnings.filter(({ code }) => code === 'EXTERNAL_RESOURCE')).toHaveLength(3)
    expect(issueCodes(report.warnings)).toEqual(expect.arrayContaining(['MISSING_VIEWPORT', 'SDK_NOT_DETECTED']))
  })

  it.each([
    ['index.html', '<meta name="referrer" content="no-referrer">'],
    ['help/rules.HTM', '<meta NAME="ReFeRrEr" content="  NeVeR  ">'],
  ])('拦截 %s 中的空 Referer 页面策略 %s', async (path, meta) => {
    await writeSite()
    const { report } = await checkTarget(await writeSite({ [path]: `${entry}${meta}` }))
    expect(report.errors).toEqual([{
      code: 'NO_REFERRER_POLICY', path,
      message: '禁止设置 no-referrer，否则子资源请求会因空 Referer 被 games.sitkin.top 防盗链拦截。',
    }])
  })

  it.each(['strict-origin-when-cross-origin', 'same-origin', 'origin'])('允许页面和同源资源使用 %s 策略', async (policy) => {
    const { report } = await checkTarget(await writeSite({
      'index.html': `${entry}<meta name="referrer" content="${policy}"><img src="./a.png" referrerpolicy="${policy}">`,
    }))
    expect(report.errors).toEqual([])
  })

  it.each([
    '<script src="./app.js" referrerpolicy="no-referrer"></script>',
    '<link rel="stylesheet" href="./app.css" referrerpolicy="no-referrer">',
    '<img src="./a.png" referrerpolicy="no-referrer">',
    '<iframe src="./extra.html" referrerpolicy="No-Referrer"></iframe>',
    '<picture><source srcset="./a.png 1x, ./b.png 2x" referrerpolicy="no-referrer"></picture>',
    '<audio src="./sound.mp3" referrerpolicy="no-referrer"></audio>',
    '<video src="./clip.mp4" poster="./cover.png" referrerpolicy="no-referrer"></video>',
  ])('拦截同源资源的 no-referrer 策略 %s', async (tag) => {
    const { report } = await checkTarget(await writeSite({ 'index.html': `${entry}${tag}` }))
    expect(report.errors).toEqual([expect.objectContaining({ code: 'NO_REFERRER_POLICY', path: 'index.html' })])
  })

  it.each([
    'https://example.com/a.png', 'http://example.com/a.png', '//example.com/a.png',
    'data:image/png;base64,AAAA', 'blob:https://example.com/id',
  ])('允许非包内资源使用 no-referrer 策略 %s', async (url) => {
    const { report } = await checkTarget(await writeSite({
      'index.html': `${entry}<img src="${url}" referrerpolicy="no-referrer">`,
    }))
    expect(report.errors).toEqual([])
  })

  it('在解压前执行文件数、单文件和总体积限额', async () => {
    const limits = { maxFileBytes: 60, maxTotalBytes: 80, maxFiles: 1 }
    for (const target of [await writeSite(), await writeZip({ 'index.html': entry, 'assets/sdk.js': sdk })]) {
      const result = await checkTarget(target, limits)
      expect(issueCodes(result.report.errors)).toEqual(expect.arrayContaining(['FILE_TOO_LARGE', 'TOTAL_TOO_LARGE', 'TOO_MANY_FILES']))
      expect(result.files).toEqual([])
    }
  })

  it('使用非零退出码和结构化报告返回命令行体检错误', async () => {
    const output = { log: vi.fn(), error: vi.fn() }
    await writeSite()
    expect(await runCli(['check', dist, '--json', '--max-files', '1'], output, {})).toBe(1)
    expect(JSON.parse(output.log.mock.calls[0]?.[0])).toMatchObject({ fileCount: 2, errors: [{ code: 'TOO_MANY_FILES' }] })
  })

  it.each([
    ['index.html', 'text/html; charset=utf-8'], ['a.htm', 'text/html; charset=utf-8'], ['a.MJS', 'text/javascript; charset=utf-8'],
    ['a.js', 'text/javascript; charset=utf-8'], ['a.css', 'text/css; charset=utf-8'], ['a.json', 'application/json; charset=utf-8'],
    ['a.wasm', 'application/wasm'], ['a.svg', 'image/svg+xml'], ['a.png', 'image/png'], ['a.jpeg', 'image/jpeg'],
    ['a.gif', 'image/gif'], ['a.webp', 'image/webp'], ['a.avif', 'image/avif'], ['a.ico', 'image/x-icon'],
    ['a.mp3', 'audio/mpeg'], ['a.ogg', 'audio/ogg'], ['a.wav', 'audio/wav'], ['a.m4a', 'audio/mp4'], ['a.mp4', 'video/mp4'],
    ['a.webm', 'video/webm'], ['a.woff', 'font/woff'], ['a.woff2', 'font/woff2'], ['a.ttf', 'font/ttf'], ['a.otf', 'font/otf'],
    ['a.txt', 'text/plain; charset=utf-8'], ['a.xml', 'application/xml; charset=utf-8'], ['a.abc', 'application/octet-stream'],
  ])('识别 %s 的 MIME 类型', (path, mime) => expect(getContentType(path)).toBe(mime))
})

describe('本地宿主沙箱', () => {
  it('在宿主页面的响应头中声明 Referer 策略', () => {
    const server = createDevHostServer('', Buffer.alloc(0))
    const request = new IncomingMessage(new Socket())
    request.method = 'GET'
    request.url = '/'
    const response = new ServerResponse(request)
    server.emit('request', request, response)
    expect(response.statusCode).toBe(200)
    expect(response.getHeader('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
  })
})

describe('发布预演和 OSS 上传', () => {
  it('按命令行、进程环境、文件、默认值读取配置', async () => {
    const envFile = join(root, '.env.local')
    await writeFile(envFile, 'OSS_BUCKET=fixture-bucket\nOSS_PUBLIC_ORIGIN=https://example.test\nOSS_PREFIX="fixture games"\n')
    const config = await loadPublishConfig({ envFile, bucket: 'flag-bucket', prefix: '/minigames/staging/' }, { OSS_PUBLIC_ORIGIN: 'https://environment.test' })
    expect(config).toMatchObject({ bucket: 'flag-bucket', origin: 'https://environment.test', prefix: 'minigames/staging', region: 'oss-cn-heyuan' })
  })

  it('在无凭据的情况下输出完整 dry run，且体检错误时阻断', async () => {
    const envFile = join(root, '.env.local')
    await writeFile(envFile, '')
    const output = { log: vi.fn(), error: vi.fn() }
    const zip = await writeZip({ 'dist/index.html': entry, 'dist/assets/sdk.js': sdk })
    const code = await runCli(['publish', zip, '--slug', 'star-pulse', '--dry-run', '--env-file', envFile], output, {})
    expect(code).toBe(0)
    const text = output.log.mock.calls.flat().join('\n')
    expect(text).toContain('已剥离压缩包顶层目录 dist/')
    expect(text).toContain('体检结果 0 个错误，0 个警告')
    expect(text).toMatch(/minigames\/star-pulse\/[a-f0-9]{10}\/assets\/sdk\.js/)
    expect(text).toContain('Content-Type: text/javascript; charset=utf-8')
    expect(text).toContain('Cache-Control: public, max-age=31536000, immutable')
    expect(text).toContain('Content-Disposition: inline')
    expect(text).toMatch(/https:\/\/games\.sitkin\.top\/minigames\/star-pulse\/[a-f0-9]{10}\/index\.html/)
    expect(text).toMatch(/https:\/\/games\.sitkin\.top\/minigames\/star-pulse\/[a-f0-9]{10}\/starward-game\.json/)
    expect(output.error).not.toHaveBeenCalled()
    output.log.mockClear()
    expect(await runCli(['publish', dist, '--slug', 'star-pulse', '--dry-run'], output, {})).toBe(1)
    expect(output.log).toHaveBeenCalledOnce()
    expect(output.log.mock.calls[0]?.[0]).toContain('缺少 index.html')
  })

  it('在每批资产完成后才上传入口，最后提交清单，并限制并发为四', async () => {
    await writeSite({ 'index.html': entry, 'assets/sdk.js': sdk, 'a.css': '', 'b.png': '', 'c.txt': '', 'd.woff2': '' })
    const config = { bucket: 'fixture', region: 'oss-cn-heyuan', origin: 'https://example.test', prefix: 'minigames' }
    const plan = createPublishPlan(await checkTarget(dist), 'star-pulse', config, new Date('2026-01-01T00:00:00Z'))
    const finished: string[] = []
    let inFlight = 0
    let maxInFlight = 0
    const adapter = {
      head: vi.fn(async (_key: string) => false),
      put: vi.fn<OssAdapter['put']>(async ({ key }) => {
        if (key.endsWith('/index.html')) expect(finished).toEqual(plan.assets.map((asset) => asset.key))
        if (key.endsWith('/starward-game.json')) expect(finished.at(-1)).toBe(plan.entry.key)
        maxInFlight = Math.max(maxInFlight, ++inFlight)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inFlight -= 1
        finished.push(key)
      }),
      delete: vi.fn(), deleteMulti: vi.fn(),
    }
    expect(await publishPlan(plan, adapter)).toBe('published')
    expect(adapter.head).toHaveBeenCalledExactlyOnceWith(plan.manifestObject.key)
    expect(maxInFlight).toBe(4)
    expect(adapter.put.mock.calls.map(([object]) => object.key)).toEqual([...plan.assets, plan.entry, plan.manifestObject].map(({ key }) => key))
    expect(plan.assets[0]?.headers['Cache-Control']).toBe('public, max-age=31536000, immutable')
    expect(plan.entry.headers).toEqual({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': 'inline', 'Cache-Control': 'public, max-age=300' })
    expect(plan.manifestObject.headers).toEqual({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' })
    expect(JSON.parse(new TextDecoder().decode(plan.manifestObject.bytes))).toMatchObject({ fileCount: 6, createdAt: '2026-01-01T00:00:00.000Z', publicUrl: plan.entryUrl, manifestUrl: plan.manifestUrl })
    expect(adapter.delete).not.toHaveBeenCalled()
    expect(adapter.deleteMulti).not.toHaveBeenCalled()
  })

  it('幂等命中时跳过上传，强制重传时仍保留顺序', async () => {
    const plan = createPublishPlan(await checkTarget(await writeSite()), 'demo', { bucket: 'fixture', region: 'region', origin: 'https://example.test', prefix: 'minigames' })
    const adapter = { head: vi.fn(async () => true), put: vi.fn<OssAdapter['put']>(async () => {}), delete: vi.fn(), deleteMulti: vi.fn() }
    expect(await publishPlan(plan, adapter)).toBe('exists')
    expect(adapter.put).not.toHaveBeenCalled()
    expect(await publishPlan(plan, adapter, true)).toBe('published')
    expect(adapter.put.mock.calls.map(([object]) => object.key)).toEqual([plan.assets[0]?.key, plan.entry.key, plan.manifestObject.key])
    expect(adapter.delete).not.toHaveBeenCalled()
    expect(adapter.deleteMulti).not.toHaveBeenCalled()
  })

  it('资产失败后不写入入口或清单，重试可完成同一版本', async () => {
    const plan = createPublishPlan(await checkTarget(await writeSite()), 'demo', { bucket: 'fixture', region: 'region', origin: 'https://example.test', prefix: 'minigames' })
    const put = vi.fn<OssAdapter['put']>(async () => {}).mockRejectedValueOnce(new Error('写入失败'))
    const adapter = { head: vi.fn(async () => false), put, delete: vi.fn(), deleteMulti: vi.fn() }
    await expect(publishPlan(plan, adapter)).rejects.toThrow('写入失败')
    expect(put).toHaveBeenCalledTimes(1)
    expect(await publishPlan(plan, adapter)).toBe('published')
    expect(put).toHaveBeenLastCalledWith(plan.manifestObject)
    expect(adapter.delete).not.toHaveBeenCalled()
    expect(adapter.deleteMulti).not.toHaveBeenCalled()
  })
})
