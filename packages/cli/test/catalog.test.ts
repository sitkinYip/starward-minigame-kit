import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatPublishedList, listPublishedGames, loadAdminRegisterConfig, registerMinigameRelease } from '../src/catalog.js'
import type { PublishedRelease } from '../src/catalog.js'
import { checkTarget } from '../src/check.js'
import { runCli } from '../src/cli.js'
import { createPublishPlan } from '../src/publish.js'
import type { OssAdapter } from '../src/publish.js'

const config = { region: 'oss-cn-heyuan', bucket: 'test-games', origin: 'https://games.example.test', prefix: 'minigames/v1+[stage]' }
const admin = { apiUrl: 'https://admin.example.test', account: '测试管理员', password: randomUUID() }
const adminEnv = { STARWARD_ADMIN_API_URL: admin.apiUrl, STARWARD_ADMIN_ACCOUNT: admin.account, STARWARD_ADMIN_PASSWORD: admin.password }
const authUrl = `${admin.apiUrl}/api/collections/game_admins/auth-with-password`
const registerUrl = `${admin.apiUrl}/api/questions/v1/admin/minigames/releases`
const encoder = new TextEncoder()

function release(slug: string, versionHash: string, createdAt = '2026-01-01T00:00:00Z'): PublishedRelease {
  const baseUrl = `${config.origin}/${config.prefix.split('/').map(encodeURIComponent).join('/')}/${slug}/${versionHash}`
  return {
    schemaVersion: 1, slug, versionHash, publicUrl: `${baseUrl}/index.html`, manifestUrl: `${baseUrl}/starward-game.json`,
    protocolVersion: 1, fileCount: 3, totalBytes: 2048, createdAt,
  }
}

const releaseKey = ({ slug, versionHash }: PublishedRelease) => `${config.prefix}/${slug}/${versionHash}/starward-game.json`

function ossFixture(releases: PublishedRelease[] = [], extra: Array<[string, Uint8Array]> = []) {
  const objects = new Map(extra)
  for (const manifest of releases) objects.set(releaseKey(manifest), encoder.encode(JSON.stringify(manifest)))
  return {
    head: vi.fn(async (key: string) => objects.has(key)),
    put: vi.fn<OssAdapter['put']>(async ({ key, bytes }) => { objects.set(key, bytes) }),
    list: vi.fn(async (prefix: string) => [...objects.keys()].filter((key) => key.startsWith(prefix))),
    get: vi.fn(async (key: string) => {
      const bytes = objects.get(key)
      if (!bytes) throw new Error('测试对象不存在。')
      return bytes
    }),
  } satisfies OssAdapter
}

function adminFixture(existed = false) {
  const token = randomUUID()
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === authUrl) return Response.json({ token })
    if (url !== registerUrl) throw new Error('未知的测试后台接口。')
    const { entryUrl, name, setAsLatest } = JSON.parse(String(init?.body))
    const [slug, versionHash] = new URL(entryUrl).pathname.split('/').slice(-3)
    return Response.json({
      existed,
      minigame: { slug, name: name ?? '演示小游戏', latestVersionHash: setAsLatest ? versionHash : null },
      release: { versionHash, entryUrl },
    })
  })
  return { token, fetch }
}

describe('OSS 发布清单', () => {
  it('仅扫描合法清单键，按游戏标识升序及发布时间降序排列，并发读取四条', async () => {
    const newest = release('alpha', '0aaaaaaaaa', '2026-02-01T01:00:00-05:00')
    const middle = release('alpha', '1aaaaaaaaa', '2026-02-01T04:00:00Z')
    const oldest = release('alpha', '2aaaaaaaaa')
    const beta = release('beta', '0bbbbbbbbb')
    const zeta = release('zeta', '0ccccccccc')
    const oss = ossFixture([zeta, oldest, newest, beta, middle], [
      [`${config.prefix}/alpha/${oldest.versionHash}/index.html`, new Uint8Array()],
      [`${config.prefix}/a/${oldest.versionHash}/starward-game.json`, new Uint8Array()],
      [`${config.prefix}/alpha/ABCD123456/starward-game.json`, new Uint8Array()],
      [`${config.prefix}/alpha/${oldest.versionHash}/assets/starward-game.json`, new Uint8Array()],
    ])
    const get = oss.get.getMockImplementation()!
    let active = 0
    let peak = 0
    oss.get.mockImplementation(async (key) => {
      peak = Math.max(peak, ++active)
      await new Promise((resolve) => setTimeout(resolve, 1))
      active -= 1
      return get(key)
    })

    const result = await listPublishedGames(config, oss)
    expect(result).toEqual({ releases: [newest, middle, oldest, beta, zeta], warnings: [] })
    expect(oss.list).toHaveBeenCalledExactlyOnceWith(`${config.prefix}/`)
    expect(oss.get).toHaveBeenCalledTimes(5)
    expect(peak).toBe(4)
    const text = formatPublishedList(result)
    for (const value of [newest.slug, newest.versionHash, newest.createdAt, '3 个文件 / 2.00 KiB', newest.publicUrl]) {
      expect(text).toContain(value)
    }
  })

  it('验证 slug，并把扫描范围收窄到对应游戏目录', async () => {
    const alpha = release('alpha', '0aaaaaaaaa')
    const oss = ossFixture([alpha, release('alpha-extra', '0bbbbbbbbb'), release('beta', '0ccccccccc')])
    await expect(listPublishedGames(config, oss, '../alpha')).rejects.toThrow('slug 须为')
    expect(oss.list).not.toHaveBeenCalled()
    expect(await listPublishedGames(config, oss, 'alpha')).toEqual({ releases: [alpha], warnings: [] })
    expect(oss.list).toHaveBeenCalledExactlyOnceWith(`${config.prefix}/alpha/`)
    expect(oss.get).toHaveBeenCalledExactlyOnceWith(releaseKey(alpha))
  })

  it.each([
    ['schemaVersion', 2], ['slug', 'wrong-game'], ['versionHash', 'fffffffff0'],
    ['publicUrl', 'javascript:void(0)'], ['manifestUrl', 'https://games.example.test/file?签名=测试'],
    ['protocolVersion', 2], ['fileCount', 1.5], ['totalBytes', -1], ['createdAt', '2026-02-30T00:00:00Z'],
  ])('为非法字段 %s 返回清单告警', async (field, value) => {
    const manifest = release('alpha', '0aaaaaaaaa')
    const key = releaseKey(manifest)
    const oss = ossFixture([], [[key, encoder.encode(JSON.stringify({ ...manifest, [field]: value }))]])
    expect(await listPublishedGames(config, oss)).toEqual({ releases: [], warnings: [{ key, message: `清单字段 ${field} 无效。` }] })
  })

  it('报告损坏清单并继续返回其他有效版本', async () => {
    const valid = release('alpha', '0aaaaaaaaa')
    const malformedKey = releaseKey(release('beta', '0bbbbbbbbb'))
    const oss = ossFixture([valid], [[malformedKey, encoder.encode('{损坏的清单')]])
    const result = await listPublishedGames(config, oss)
    expect(result).toEqual({ releases: [valid], warnings: [{ key: malformedKey, message: '清单不是有效的 UTF-8 JSON。' }] })
    expect(formatPublishedList(result)).toContain(`警告 ${malformedKey}`)
  })
})

describe('后台登记客户端', () => {
  it.each([401, 403])('认证 HTTP %s 时提示检查账号密码并隐藏响应内容', async (status) => {
    const { fetch, token } = adminFixture()
    fetch.mockResolvedValueOnce(Response.json({ message: `${admin.password} ${token}` }, { status }))
    const promise = registerMinigameRelease(admin, release('alpha', '0aaaaaaaaa'), {}, fetch)
    await expect(promise).rejects.toThrow(`后台管理员认证失败（HTTP ${status}）`)
    await expect(promise).rejects.not.toThrow(admin.password)
    await expect(promise).rejects.not.toThrow(token)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([404, 409])('只在 HTTP %s 响应提示迁移时给出迁移说明', async (status) => {
    const { fetch, token } = adminFixture()
    const manifest = release('alpha', '0aaaaaaaaa')
    fetch.mockResolvedValueOnce(Response.json({ token }))
    fetch.mockResolvedValueOnce(Response.json({ message: `小游戏库尚未迁移 ${token}` }, { status }))
    const pending = registerMinigameRelease(admin, manifest, {}, fetch)
    await expect(pending).rejects.toThrow('后台小游戏库尚未迁移')
    await expect(pending).rejects.not.toThrow(token)

    fetch.mockResolvedValueOnce(Response.json({ token }))
    fetch.mockResolvedValueOnce(Response.json({ message: '找不到版本接口' }, { status }))
    await expect(registerMinigameRelease(admin, manifest, {}, fetch)).rejects.toThrow(`后台版本登记失败（HTTP ${status}）`)
  })

  it('登记请求失败时隐藏网络异常中的密码与令牌', async () => {
    const { fetch, token } = adminFixture()
    fetch.mockResolvedValueOnce(Response.json({ token }))
    fetch.mockRejectedValueOnce(new Error(`${admin.password} ${token}`))
    const pending = registerMinigameRelease(admin, release('alpha', '0aaaaaaaaa'), {}, fetch)
    await expect(pending).rejects.toThrow('后台版本登记请求失败')
    await expect(pending).rejects.not.toThrow(admin.password)
    await expect(pending).rejects.not.toThrow(token)
  })
})

describe('巡检、发布登记与历史同步命令', () => {
  let root: string
  let envFile: string
  let output: { log: ReturnType<typeof vi.fn<(message: string) => void>>; error: ReturnType<typeof vi.fn<(message: string) => void>> }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'starward-catalog-'))
    envFile = join(root, '.env.local')
    await writeFile(envFile, '')
    output = { log: vi.fn(), error: vi.fn() }
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  function ossFlags() {
    return ['--prefix', config.prefix, '--origin', config.origin, '--env-file', envFile]
  }

  async function writeGame() {
    const target = join(root, 'dist')
    await mkdir(target)
    await writeFile(join(target, 'index.html'), '<meta name="viewport" content="width=device-width"><script src="./sdk.js"></script>')
    await writeFile(join(target, 'sdk.js'), 'const protocol = "starward:connect"')
    return target
  }

  it('给出参数、进程环境、文件和默认地址的优先级', async () => {
    await writeFile(envFile, 'STARWARD_ADMIN_API_URL=https://file.example.test\nSTARWARD_ADMIN_ACCOUNT=文件账号\n')
    const flags = { envFile, apiUrl: 'https://flag.example.test:8443/', adminAccount: '命令行账号' }
    expect(await loadAdminRegisterConfig(flags, adminEnv)).toEqual({ apiUrl: 'https://flag.example.test:8443', account: '命令行账号', password: admin.password })
    expect(await loadAdminRegisterConfig({ envFile }, adminEnv)).toEqual(admin)
    const passwordEnv = { STARWARD_ADMIN_PASSWORD: admin.password }
    expect(await loadAdminRegisterConfig({ envFile }, passwordEnv)).toMatchObject({ apiUrl: 'https://file.example.test', account: '文件账号' })
    await writeFile(envFile, '')
    expect(await loadAdminRegisterConfig({ envFile }, { ...passwordEnv, STARWARD_ADMIN_ACCOUNT: admin.account })).toMatchObject({ apiUrl: 'https://api.sitkin.top' })
  })

  it.each(['ftp://example.test', 'https://example.test/path/..', 'https://@example.test', 'https://example.test/?'])('拒绝非源站形式的后台地址 %s', async (apiUrl) => {
    await expect(loadAdminRegisterConfig({ apiUrl, envFile }, adminEnv)).rejects.toThrow('后台 API 地址须为')
  })

  it('list --json 输出有效版本、损坏清单告警和指定游戏范围', async () => {
    const alpha = release('alpha', '0aaaaaaaaa')
    const bad = releaseKey(release('alpha', '1aaaaaaaaa'))
    const oss = ossFixture([alpha, release('beta', '0bbbbbbbbb')], [[bad, encoder.encode('无效 JSON')]])
    const createOssAdapter = vi.fn(async () => oss)
    const code = await runCli(['list', '--json', '--slug', 'alpha', ...ossFlags()], output, {}, { createOssAdapter })
    expect(code).toBe(0)
    expect(output.error).not.toHaveBeenCalled()
    expect(output.log).toHaveBeenCalledOnce()
    expect(JSON.parse(output.log.mock.calls[0]![0])).toEqual({ releases: [alpha], warnings: [{ key: bad, message: '清单不是有效的 UTF-8 JSON。' }] })
    expect(createOssAdapter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prefix: config.prefix, origin: config.origin }))
  })

  it('publish --register --dry-run 离线展示登记计划且无需管理员凭据', async () => {
    const target = await writeGame()
    const createOssAdapter = vi.fn(async () => ossFixture())
    const { fetch } = adminFixture()
    const code = await runCli([
      'publish', target, '--slug', 'alpha', '--register', '--dry-run', '--name', '游戏名', '--notes', '版本说明', '--no-latest',
      '--api-url', admin.apiUrl, '--admin-account', admin.account, ...ossFlags(),
    ], output, {}, { createOssAdapter, fetch })
    expect(code).toBe(0)
    const text = output.log.mock.calls.flat().join('\n')
    for (const value of ['发布预演', '后台登记预演', registerUrl, '"name": "游戏名"', '"releaseNotes": "版本说明"', '"setAsLatest": false']) {
      expect(text).toContain(value)
    }
    expect(text).not.toContain(admin.account)
    expect(createOssAdapter).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('发布成功后按后端契约登记，并遵循显示名、说明和推荐版本开关', async () => {
    const target = await writeGame()
    const oss = ossFixture()
    const { fetch, token } = adminFixture()
    const slug = 'a'.repeat(48)
    const code = await runCli([
      'publish', target, '--slug', slug, '--register', '--name', '游戏名', '--notes', '版本说明', '--no-latest',
      '--api-url', admin.apiUrl, '--admin-account', admin.account, ...ossFlags(),
    ], output, { ...adminEnv, STARWARD_ADMIN_ACCOUNT: '环境账号' }, { createOssAdapter: async () => oss, fetch })
    expect(code).toBe(0)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.invocationCallOrder[0]).toBeGreaterThan(oss.put.mock.invocationCallOrder.at(-1)!)
    expect(fetch).toHaveBeenNthCalledWith(1, authUrl, expect.objectContaining({
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: admin.account, password: admin.password }),
    }))
    const [url, request] = fetch.mock.calls[1]!
    expect(url).toBe(registerUrl)
    expect(request).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token } })
    const body = JSON.parse(String(request?.body))
    const manifest = JSON.parse(new TextDecoder().decode(oss.put.mock.calls.at(-1)![0].bytes))
    expect(body.requestId).toMatch(/^cli-register:/)
    expect(body.requestId.length).toBeLessThanOrEqual(100)
    expect(body).toEqual({
      requestId: body.requestId, entryUrl: manifest.publicUrl, name: '游戏名', releaseNotes: '版本说明',
      protocolVersion: manifest.protocolVersion, fileCount: manifest.fileCount, totalBytes: manifest.totalBytes, publishedAt: manifest.createdAt, setAsLatest: false,
    })
    const text = output.log.mock.calls.flat().join('\n')
    expect(text).toContain('后台登记成功 · 已新建版本')
    expect(text).toContain('所属游戏 游戏名')
    expect(text).toContain('推荐版本 否')
    expect(text).not.toContain(admin.password)
    expect(text).not.toContain(token)
  })

  it('复用已有 OSS 版本的原始清单补登记', async () => {
    const target = await writeGame()
    const archived = createPublishPlan(await checkTarget(target), 'alpha', { ...config, origin: 'https://old-games.example.test' }, new Date('2026-01-01T00:00:00Z'))
    const oss = ossFixture([archived.manifest])
    const { fetch } = adminFixture(true)
    const code = await runCli(['publish', target, '--slug', 'alpha', '--register', ...ossFlags()], output, adminEnv, { createOssAdapter: async () => oss, fetch })
    expect(code).toBe(0)
    expect(oss.put).not.toHaveBeenCalled()
    expect(oss.get).toHaveBeenCalledExactlyOnceWith(archived.manifestObject.key)
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({
      publishedAt: archived.manifest.createdAt, entryUrl: archived.entryUrl, setAsLatest: true,
    })
    const text = output.log.mock.calls.flat().join('\n')
    expect(text).toContain('此版本已发布')
    expect(text).toContain(archived.entryUrl)
    expect(text).toContain('后台登记成功 · 已更新现有版本')
    expect(text).toContain('推荐版本 是')
  })

  it('缺少管理员凭据时在上传前报错', async () => {
    const target = await writeGame()
    const createOssAdapter = vi.fn(async () => ossFixture())
    const { fetch } = adminFixture()
    expect(await runCli(['publish', target, '--slug', 'alpha', '--register', ...ossFlags()], output, {}, { createOssAdapter, fetch })).toBe(1)
    expect(output.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('在 .env.local 或环境变量中配置 STARWARD_ADMIN_ACCOUNT 和 STARWARD_ADMIN_PASSWORD'))
    expect(createOssAdapter).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('通过 sync-catalog 从旧到新登记所有游戏，每组仅推荐最新版本', async () => {
    const old = release('alpha', '0aaaaaaaaa')
    const newer = release('alpha', '1aaaaaaaaa', '2026-03-01T00:00:00Z')
    const newest = release('alpha', '2aaaaaaaaa', '2026-06-01T00:00:00Z')
    const beta = release('beta', '0bbbbbbbbb')
    const oss = ossFixture([beta, newer, newest, old])
    const { fetch, token } = adminFixture()
    expect(await runCli(['sync-catalog', '--json', ...ossFlags()], output, adminEnv, { createOssAdapter: async () => oss, fetch })).toBe(0)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([authUrl, registerUrl, registerUrl, registerUrl, registerUrl])
    const planned = [old, newer, newest, beta].map((version, index) => ({
      entryUrl: version.publicUrl, publishedAt: version.createdAt, setAsLatest: index >= 2,
    }))
    expect(fetch.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)))).toMatchObject(planned)
    expect(fetch.mock.calls.slice(1).every(([, init]) => (init?.headers as Record<string, string>).Authorization === token)).toBe(true)
    expect(JSON.parse(output.log.mock.calls[0]![0])).toMatchObject({
      dryRun: false, releases: planned.map(({ entryUrl, setAsLatest }) => ({ publicUrl: entryUrl, setAsLatest, registration: { existed: false } })), warnings: [],
    })
    expect(oss.put).not.toHaveBeenCalled()
  })

  it('sync-catalog --dry-run 仅扫描 OSS 并列出预演顺序', async () => {
    const oldest = release('alpha', '0aaaaaaaaa')
    const newest = release('alpha', '1aaaaaaaaa', '2026-02-01T00:00:00Z')
    const oss = ossFixture([newest, oldest, release('beta', '0bbbbbbbbb')])
    const { fetch } = adminFixture()
    expect(await runCli(['sync-catalog', '--dry-run', '--json', '--slug', 'alpha', ...ossFlags()], output, {}, { createOssAdapter: async () => oss, fetch })).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(oss.list).toHaveBeenCalledExactlyOnceWith(`${config.prefix}/alpha/`)
    expect(JSON.parse(output.log.mock.calls[0]![0])).toEqual({
      dryRun: true, releases: [{ ...oldest, setAsLatest: false }, { ...newest, setAsLatest: true }], warnings: [],
    })
  })

  it('记录单条登记失败并继续同步剩余版本', async () => {
    const old = release('alpha', '0aaaaaaaaa')
    const latest = release('alpha', '1aaaaaaaaa', '2026-02-01T00:00:00Z')
    const oss = ossFixture([latest, old])
    const { fetch, token } = adminFixture()
    fetch.mockResolvedValueOnce(Response.json({ token }))
    fetch.mockResolvedValueOnce(Response.json({ message: `${token} ${admin.password}` }, { status: 500 }))
    expect(await runCli(['sync-catalog', '--json', ...ossFlags()], output, adminEnv, { createOssAdapter: async () => oss, fetch })).toBe(1)
    const text = output.log.mock.calls[0]![0]
    expect(JSON.parse(text)).toMatchObject({ releases: [
      { ...old, setAsLatest: false, error: '后台版本登记失败（HTTP 500）。' },
      { ...latest, setAsLatest: true, registration: { existed: false } },
    ] })
    expect(text).not.toContain(token)
    expect(text).not.toContain(admin.password)
  })
})
