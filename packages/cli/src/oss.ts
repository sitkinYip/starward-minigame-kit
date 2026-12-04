import type { OssAdapter, PublishConfig } from './publish.js'

function ossError(action: string, key: string, error: unknown): Error {
  const status = (error as { status?: unknown } | null)?.status
  return new Error(`OSS ${action}失败（${key}${typeof status === 'number' ? `，HTTP ${status}` : ''}），请检查网络、地域或 RAM 权限。`)
}

export async function createOssAdapter(config: PublishConfig): Promise<OssAdapter> {
  const { accessKeyId, accessKeySecret, bucket, region } = config
  if (!accessKeyId?.trim() || !accessKeySecret?.trim()) {
    throw new Error('缺少 OSS 发布凭据。请把 .env.example 复制为 .env.local 后填写 OSS_ACCESS_KEY_ID 和 OSS_ACCESS_KEY_SECRET，或通过环境变量提供。')
  }
  const { default: OSS } = await import('ali-oss')
  const client = new OSS({ region, bucket, accessKeyId, accessKeySecret, secure: true })
  return {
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
