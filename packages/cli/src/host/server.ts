import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { renderHostPage } from './page.js'

export function createDevHostServer(initialUrl: string, script: Buffer) {
  const html = renderHostPage(initialUrl)
  return createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; frame-src http: https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' }).end('请求方法不受支持。')
    } else if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html)
    } else if (request.url === '/client.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(script)
    } else {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('页面不存在。')
    }
  })
}

export async function startDevHost(port: number, initialUrl = ''): Promise<void> {
  let script: Buffer
  try { script = await readFile(new URL('./client.js', import.meta.url)) } catch { throw new Error('缺少宿主浏览器脚本，请先运行 pnpm build。') }
  const server = createDevHostServer(initialUrl, script)
  await new Promise<void>((resolve, reject) => {
    server.once('error', () => reject(new Error(`无法监听本地端口 ${port}，请换一个端口。`)))
    server.listen(port, '127.0.0.1', resolve)
  })
}
