import type { OssAdapter, PublishConfig } from './publish.js'

function ossError(action: string, key: string, error: unknown, permission?: string): Error {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown }
  if (permission && (status === 403 || code === 'AccessDenied')) {
    return new Error(`OSS ${action}失败（${key}，访问被拒绝）。请检查当前 RAM 账号对对应前缀的 ${permission} 权限。`)
  }
  return new Error(`OSS ${action}失败（${key}${typeof status === 'number' ? `，HTTP ${status}` : ''}），请检查网络、地域或 RAM 权限。`)
}

export async function createOssAdapter(config: PublishConfig): Promise<OssAdapter> {
  const { accessKeyId, accessKeySecret, bucket, region } = config
  if (!accessKeyId?.trim() || !accessKeySecret?.trim()) {
    throw new Error('缺少 OSS 访问凭据。请把 .env.example 复制为 .env.local 后填写 OSS_ACCESS_KEY_ID 和 OSS_ACCESS_KEY_SECRET，或通过环境变量提供。')
  }
  const { default: OSS } = await import('ali-oss')
  let client: InstanceType<typeof OSS>
  try {
    client = new OSS({ region, bucket, accessKeyId, accessKeySecret, secure: true })
  } catch {
    throw new Error('无法初始化 OSS 客户端，请检查 OSS 地域、Bucket 和访问凭据配置。')
  }
  return {
    async list(prefix) {
      const keys: string[] = []
      const seenTokens = new Set<string>()
      let token: string | undefined
      for (;;) {
        const page = await client.listV2({ prefix, 'max-keys': 1000, 'continuation-token': token }).catch((error: unknown) => {
          throw ossError('列出对象', prefix, error, 'oss:ListObjects')
        })
        for (const { name } of page.objects ?? []) keys.push(name)
        if (!page.isTruncated) return keys
        token = page.nextContinuationToken
        if (!token || seenTokens.has(token)) throw new Error('OSS 对象列表返回了无效的分页标记。')
        seenTokens.add(token)
      }
    },
    async get(key) {
      let content: unknown
      try {
        content = (await client.get(key)).content
      } catch (error) {
        throw ossError('读取对象', key, error, 'oss:GetObject')
      }
      if (!(content instanceof Uint8Array)) throw new Error(`OSS 未返回对象内容（${key}）。`)
      return new Uint8Array(content.buffer, content.byteOffset, content.byteLength)
    },
    async head(key) {
      try { await client.head(key); return true } catch (error) {
        const { status, code } = error as { status?: number; code?: string }
        if (code === 'NoSuchKey' || (status === 404 && (!code || code === 'NotFound'))) return false
        throw ossError('查询', key, error)
      }
    },
    async put({ key, bytes, headers }) {
      try {
        await client.put(key, Buffer.from(bytes), { mime: headers['Content-Type'], headers })
      } catch (error) { throw ossError('上传', key, error) }
    },
  }
}
