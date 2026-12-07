import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHostMessage } from '@starward/minigame-protocol'
import type { HostToGameMessage } from '@starward/minigame-protocol'
import { startMockHost } from '../src/mock-host.js'
import { TestElement, createSettingsForm } from './simulation-dom.js'

const cleanups: Array<() => void> = []
afterEach(() => { for (const stop of cleanups.splice(0)) stop() })

function setup() {
  const settings = createSettingsForm()
  const elements = new Map([
    ...['.panel', '.toggle', '.mask', '[data-mask-time]', '[data-status]', '.log', '[data-reset]',
      '[data-exit]', 'dialog', '[data-cancel-exit]', '[data-confirm-exit]'].map((key) => [key, new TestElement()] as const),
    ['form', settings.form],
  ])
  const node = new TestElement()
  const root = Object.assign(new TestElement(), { elementsBySelector: elements })
  const browser = {
    crypto, setInterval, clearInterval,
    document: {
      createElement: () => Object.assign(node, { attachShadow: () => root }),
      body: { append() {} }, removeEventListener() {},
    },
  }
  const mock = startMockHost(browser as unknown as Window)
  const messages: HostToGameMessage[] = []
  mock.port.onmessage = (event: MessageEvent<unknown>) => {
    const message = parseHostMessage(event.data)
    if (message) messages.push(message)
  }
  cleanups.push(() => { mock.stop(); mock.port.close() })
  return { messages, element: (selector: string) => elements.get(selector)!, post: (message: unknown) => mock.port.postMessage(message), ...settings }
}

const ready = (customExit: unknown) => (
  { type: 'game:ready', payload: { capabilities: { inGameCooldown: false, inGameRetry: false, customExit } } }
)
const request = (requestId: string, method = 'ui.requestExit', params?: unknown) => (
  { type: 'game:jsapi', requestId, payload: { method, params } }
)

describe('本地 Mock 宿主 JSAPI', () => {
  it('仅在初始化宣告注册方法，合法的首次启动声明接管退出', async () => {
    const { messages, post, element } = setup()
    await vi.waitFor(() => expect(messages).toHaveLength(2))
    expect(messages[0]).toMatchObject({ type: 'host:init', payload: { jsapi: { version: 1, methods: ['ui.requestExit'] } } })
    expect(messages[1]).toMatchObject({ type: 'host:contextUpdate' })
    expect(messages[1]).not.toHaveProperty('payload.jsapi')
    expect(element('[data-status]').textContent).toContain('宿主退出')
    expect(element('[data-exit]').hidden).toBe(false)
    post(ready('true'))
    post(request('同步'))
    await vi.waitFor(() => expect(messages).toHaveLength(3))
    expect(element('[data-exit]').hidden).toBe(false)
    post(ready(true))
    post(ready(false))
    post(request('同步2'))
    await vi.waitFor(() => expect(messages).toHaveLength(4))
    expect(element('[data-status]').textContent).toContain('游戏自绘退出')
    expect(element('[data-exit]').hidden).toBe(true)
  })

  it('正式游玩展示可取消的确认，旧退出事件沿用同一个弹层', async () => {
    const { messages, element, post } = setup()
    post(request('退出', 'ui.requestExit', {}))
    await vi.waitFor(() => expect(messages).toContainEqual({
      type: 'host:jsapiResponse', requestId: '退出', ok: true, data: { outcome: 'confirm_shown' },
    }))
    expect(element('dialog').open).toBe(true)
    expect(element('.log').textContent).not.toContain('已模拟退出游戏')
    element('[data-cancel-exit]').click()
    expect(element('dialog').open).toBe(false)
    post({ type: 'game:event', payload: { name: 'exit_requested', payload: { skipConfirm: true } } })
    await vi.waitFor(() => expect(element('dialog').open).toBe(true))
    element('[data-confirm-exit]').click()
    expect(element('dialog').open).toBe(false)
    expect(element('.log').textContent).toContain('已模拟退出游戏')
    expect(messages).toHaveLength(3)
  })

  it.each(['replay', 'preview'])('在 %s 模式回包并记录模拟退场', async (mode) => {
    const { messages, post, element, setMode } = setup()
    setMode(mode)
    post(request('退出'))
    await vi.waitFor(() => expect(messages).toContainEqual({
      type: 'host:jsapiResponse', requestId: '退出', ok: true, data: { outcome: 'closed' },
    }))
    expect(element('dialog').open).toBe(false)
    expect(element('.log').textContent).toContain('已模拟退出游戏')
  })

  it('拒绝未注册的方法和尝试跳过确认的参数', async () => {
    const { messages, post, element } = setup()
    post(request('未知', 'ui.share'))
    post(request('参数', 'ui.requestExit', { skipConfirm: true }))
    post(request('载荷', 'ui.requestExit', null))
    await vi.waitFor(() => expect(messages).toHaveLength(5))
    expect(messages[2]).toMatchObject({ type: 'host:jsapiResponse', requestId: '未知', ok: false, error: { code: 'METHOD_NOT_FOUND' } })
    expect(messages[3]).toMatchObject({ type: 'host:jsapiResponse', requestId: '参数', ok: false, error: { code: 'INVALID_PARAMS' } })
    expect(messages[4]).toMatchObject({ type: 'host:jsapiResponse', requestId: '载荷', ok: false, error: { code: 'INVALID_PARAMS' } })
    expect(element('dialog').open).toBe(false)
  })
})
