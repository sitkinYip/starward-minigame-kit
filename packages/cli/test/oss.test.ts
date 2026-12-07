import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createOssAdapter } from '../src/oss.js'

const client = vi.hoisted(() => ({ listV2: vi.fn(), get: vi.fn() }))
vi.mock('ali-oss', () => ({
  default: class {
    listV2 = client.listV2
    get = client.get
  },
}))

const config = {
  region: 'oss-cn-heyuan', bucket: 'test-games', origin: 'https://games.example.test', prefix: 'minigames',
  accessKeyId: randomUUID(), accessKeySecret: randomUUID(),
}

beforeEach(() => vi.resetAllMocks())

describe('OSS 只读适配器', () => {
  it('传递分页标记，直到最后一页并保留完整对象键', async () => {
    const prefix = 'minigames/demo/'
    const first = `${prefix}0123456789/index.html`
    const last = `${prefix}9876543210/starward-game.json`
    client.listV2
      .mockResolvedValueOnce({ objects: [{ name: first }], isTruncated: true, nextContinuationToken: '下一页' })
      .mockResolvedValueOnce({ objects: [], isTruncated: true, nextContinuationToken: '末页' })
      .mockResolvedValueOnce({ objects: [{ name: last }], isTruncated: false })

    const oss = await createOssAdapter(config)
    expect(await oss.list(prefix)).toEqual([first, last])
    expect(client.listV2.mock.calls.map(([query]) => query)).toEqual([
      { prefix, 'max-keys': 1000, 'continuation-token': undefined },
      { prefix, 'max-keys': 1000, 'continuation-token': '下一页' },
      { prefix, 'max-keys': 1000, 'continuation-token': '末页' },
    ])
  })

  it('分页标记重复时报告错误，避免返回不完整结果', async () => {
    client.listV2.mockResolvedValue({ objects: [], isTruncated: true, nextContinuationToken: '重复标记' })
    const oss = await createOssAdapter(config)
    await expect(oss.list('minigames/')).rejects.toThrow('分页标记')
    expect(client.listV2).toHaveBeenCalledTimes(2)
  })

  it('读取对象并返回准确的字节区间', async () => {
    const key = 'minigames/demo/0123456789/starward-game.json'
    client.get.mockResolvedValue({ content: Buffer.from([0, 230, 128, 187, 255]).subarray(1, 4) })
    const oss = await createOssAdapter(config)
    expect(await oss.get(key)).toEqual(new Uint8Array([230, 128, 187]))
    expect(client.get).toHaveBeenCalledExactlyOnceWith(key)
  })

  it.each([{ status: 403 }, { code: 'AccessDenied' }])('报告 RAM 权限并隐藏 SDK 原始错误', async (details) => {
    const key = 'minigames/demo/0123456789/starward-game.json'
    const rawError = Object.assign(new Error(`${config.accessKeyId} ${config.accessKeySecret}`), details)
    client.listV2.mockRejectedValue(rawError)
    client.get.mockRejectedValue(rawError)
    const oss = await createOssAdapter(config)

    for (const [operation, permission] of [
      [oss.list('minigames/demo/'), 'oss:ListObjects'],
      [oss.get(key), 'oss:GetObject'],
    ] as const) {
      const reason = await operation.catch((error: unknown) => error)
      expect(reason).toBeInstanceOf(Error)
      const message = (reason as Error).message
      expect(message).toContain('当前 RAM 账号')
      expect(message).toContain(permission)
      expect(message).toContain('minigames/demo/')
      expect(message).not.toContain(config.accessKeyId)
      expect(message).not.toContain(config.accessKeySecret)
    }
  })
})
