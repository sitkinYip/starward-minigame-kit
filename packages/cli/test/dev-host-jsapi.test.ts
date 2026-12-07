import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHostMessage } from '@starward/minigame-protocol'
import type { HostToGameMessage } from '@starward/minigame-protocol'
import { TestElement, createSettingsForm } from '../../sdk/test/simulation-dom.js'
import { renderHostPage } from '../src/host/page.js'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function setup() {
  vi.resetModules()
  const settings = createSettingsForm()
  const elements = new Map([
    ...['screen', 'game-url', 'log', 'connection', 'overlay', 'overlay-title', 'overlay-detail', 'reopen', 'exit',
      'exit-dialog', 'exit-cancel', 'exit-confirm', 'game-state', 'load-form', 'viewport', 'reset'].map((id) => [id, new TestElement()] as const),
    ['settings', settings.form],
  ])
  const element = (id: string) => elements.get(id)!
  const messages: HostToGameMessage[] = []
  const ports: MessagePort[] = []
  const parentPorts: MessagePort[] = []
  const channels = MessageChannel
  vi.stubGlobal('MessageChannel', class extends channels {
    constructor() { super(); parentPorts.push(this.port1) }
  })
  const frame = Object.assign(new TestElement(), {
    contentWindow: {
      postMessage(_message: unknown, _origin: string, [port]: [MessagePort]) {
        ports.push(port)
        port.onmessage = (event: MessageEvent<unknown>) => {
          const message = parseHostMessage(event.data)
          if (message) messages.push(message)
        }
      },
    },
  })
  Object.assign(element('screen'), { prepend() {} })
  vi.stubGlobal('document', { getElementById: element, createElement: () => frame })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('location', { origin: 'http://host.test' })
  const interval = vi.spyOn(globalThis, 'setInterval')
  cleanups.push(() => {
    for (const { value } of interval.mock.results) clearInterval(value)
    for (const port of [...parentPorts, ...ports]) port.close()
  })
  element('game-url').value = 'https://game.test/'
  await import('../src/host/client.js')
  return {
    messages, element, frame, load: () => frame.dispatchEvent(new Event('load')),
    post: (message: unknown) => ports.at(-1)!.postMessage(message),
    ...settings,
  }
}

const ready = (capabilities: object) => ({ type: 'game:ready', payload: { capabilities } })
const defaults = { inGameCooldown: false, inGameRetry: false }
const request = (requestId: string, method = 'ui.requestExit', params?: unknown) => (
  { type: 'game:jsapi', requestId, payload: { method, params } }
)

describe('CLI 调试宿主 JSAPI', () => {
  it('在页面提供退出按钮和带明确操作的确认对话框', () => {
    const html = renderHostPage('')
    expect(html).toContain('id="exit" class="escape" type="button" disabled')
    expect(html).toContain('<dialog id="exit-dialog"')
    expect(html).toContain('继续游戏')
    expect(html).toContain('确认退出')
  })

  it('等待首次合法启动声明后才隐藏退出按钮，重载与退场时恢复', async () => {
    const { messages, element, frame, load, post } = await setup()
    expect(element('exit').hidden).toBe(false)
    expect(element('exit').disabled).toBe(false)
    load()
    post(ready({ ...defaults, customExit: 1 }))
    post({ type: 'game:event', payload: { name: '已初始化' } })
    await vi.waitFor(() => expect(element('log').textContent).toContain('已初始化'))
    expect(messages[0]).toMatchObject({ type: 'host:init', payload: { jsapi: { version: 1, methods: ['ui.requestExit'] } } })
    expect(element('exit').hidden).toBe(false)
    post(ready({ ...defaults, customExit: true }))
    await vi.waitFor(() => expect(element('exit').hidden).toBe(true))
    post(ready({ ...defaults, customExit: false }))
    await vi.waitFor(() => expect(element('log').textContent).toContain('"customExit":false'))
    expect(element('exit').hidden).toBe(true)
    load()
    expect(element('connection').textContent).toBe('等待游戏握手')
    expect(element('exit').hidden).toBe(false)
    post(ready(defaults))
    await vi.waitFor(() => expect(element('connection').textContent).toBe('已连接游戏'))
    expect(element('exit').hidden).toBe(false)
    post({ type: 'game:exit', payload: { reason: 'user_cancel' } })
    await vi.waitFor(() => expect(frame.removed).toBe(true))
    expect(element('exit').hidden).toBe(false)
    expect(element('exit').disabled).toBe(true)
  })

  it('正式游玩立即回包但等待玩家确认，兼容事件也需要确认', async () => {
    const { messages, element, frame, load, post } = await setup()
    load()
    post(ready({ ...defaults, customExit: true }))
    post(request('退出', 'ui.requestExit', {}))
    await vi.waitFor(() => expect(messages).toContainEqual({
      type: 'host:jsapiResponse', requestId: '退出', ok: true, data: { outcome: 'confirm_shown' },
    }))
    expect(element('exit-dialog').open).toBe(true)
    expect(frame.removed).toBe(false)
    element('exit-cancel').click()
    expect(element('exit-dialog').open).toBe(false)
    expect(frame.removed).toBe(false)
    post({ type: 'game:event', payload: { name: 'exit_requested', payload: { skipConfirm: true } } })
    await vi.waitFor(() => expect(element('exit-dialog').open).toBe(true))
    element('exit-confirm').click()
    expect(element('exit-dialog').open).toBe(false)
    expect(frame.removed).toBe(true)
    expect(element('exit').hidden).toBe(false)
    expect(element('overlay-title').textContent).toBe('已退出游戏')
  })

  it.each(['replay', 'preview'])('在 %s 模式先回包，随后直接退场', async (mode) => {
    const { messages, element, frame, load, post, setMode } = await setup()
    load()
    setMode(mode)
    post(request('退出'))
    await vi.waitFor(() => expect(messages).toContainEqual({
      type: 'host:jsapiResponse', requestId: '退出', ok: true, data: { outcome: 'closed' },
    }))
    expect(messages).toContainEqual(expect.objectContaining({ type: 'host:contextUpdate', payload: expect.objectContaining({ mode }) }))
    expect(messages.find((message) => message.type === 'host:contextUpdate')).not.toHaveProperty('payload.jsapi')
    expect(element('exit-dialog').open).toBe(false)
    await vi.waitFor(() => expect(frame.removed).toBe(true))
    expect(element('exit').hidden).toBe(false)
  })

  it('拒绝未知方法和跳过确认的参数，保持游戏可继续', async () => {
    const { messages, load, frame, element, post } = await setup()
    load()
    post(request('未知', 'ui.share'))
    post(request('参数', 'ui.requestExit', { skipConfirm: true }))
    post(request('载荷', 'ui.requestExit', []))
    await vi.waitFor(() => expect(messages).toHaveLength(4))
    expect(messages[1]).toMatchObject({ type: 'host:jsapiResponse', requestId: '未知', ok: false, error: { code: 'METHOD_NOT_FOUND' } })
    expect(messages[2]).toMatchObject({ type: 'host:jsapiResponse', requestId: '参数', ok: false, error: { code: 'INVALID_PARAMS' } })
    expect(messages[3]).toMatchObject({ type: 'host:jsapiResponse', requestId: '载荷', ok: false, error: { code: 'INVALID_PARAMS' } })
    expect(element('exit-dialog').open).toBe(false)
    expect(frame.removed).toBe(false)
  })
})
