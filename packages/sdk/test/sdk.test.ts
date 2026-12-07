import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { JSAPI_METHODS, JSAPI_VERSION, parseGameMessage } from '@starward/minigame-protocol'
import type { HostToGameMessage, StarwardHostContext, StarwardHostState } from '@starward/minigame-protocol'
import { createStarwardGameClient } from '../src/index.js'
import { createSimulation, defaultSimulationSettings } from '../src/simulator.js'

const currentState = (delta: Partial<StarwardHostState> = {}): StarwardHostState => ({
  wrongCount: 0, cooldownUntil: null, locked: false, serverTime: new Date().toISOString(), ...delta,
})
const context = (state = currentState()): StarwardHostContext => ({
  protocolVersion: 1, sessionId: 'test-session', muted: false, reducedMotion: false,
  mode: 'play', theme: 'dark', config: {}, rules: { hasPenalty: true, judgeMode: 'result' },
  safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, state,
})
const ports: MessagePort[] = []
afterEach(() => {
  for (const port of ports.splice(0)) port.close()
  vi.useRealTimers()
})

function setup({ native = false, submitTimeoutMs = 1000, jsapiTimeoutMs = 1000 } = {}) {
  const bus = new EventTarget()
  const parent = { postMessage: vi.fn() }
  const browser = { parent, location: { search: '?starwardMock=0' }, addEventListener: bus.addEventListener.bind(bus) }
  if (native) Object.assign(browser, { parent: browser })
  const client = createStarwardGameClient({ window: browser as unknown as Window, submitTimeoutMs, jsapiTimeoutMs })
  const { port1, port2 } = new MessageChannel()
  ports.push(port1, port2)
  const received: unknown[] = []
  port1.onmessage = (event: MessageEvent<unknown>) => received.push(event.data)
  const connect = (port = port2, from: unknown = native ? null : parent, sessionId = 'test-session') => {
    const handshake = { type: 'starward:connect', protocolVersion: 1, sessionId }
    const event = Object.assign(new Event('message'), { data: native ? JSON.stringify(handshake) : handshake, ports: [port], source: from })
    bus.dispatchEvent(event)
  }
  const postRaw = (message: unknown) => port1.postMessage(native ? JSON.stringify(message) : message)
  const post = (message: HostToGameMessage) => postRaw(message)
  const init = async (payload = context()) => {
    connect()
    post({ type: 'host:init', payload })
    await vi.waitFor(() => expect(client.getContext()).toEqual(payload))
  }
  return { client, parent, received, connect, init, post, postRaw }
}

describe('SDK 端口通信', () => {
  it('先监听再发启动消息，忽略错误来源与会话并顺序发送缓冲消息', async () => {
    const { client, parent, received, connect, post } = setup()
    expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'starward:boot', protocolVersion: 1 }, '*')
    client.emitEvent('first', { count: 1 })
    const ready = client.ready({ capabilities: { inGameCooldown: true } })
    client.exit('user_cancel', '返回宿主')
    connect(undefined, {})
    expect(client.getContext()).toBeNull()
    connect()
    post({ type: 'host:init', payload: { ...context(), sessionId: 'other' } })
    const initial = context()
    post({ type: 'host:init', payload: initial })
    expect(await ready).toEqual(initial)
    const duplicate = new MessageChannel()
    ports.push(duplicate.port1, duplicate.port2)
    connect(duplicate.port2)
    post({ type: 'host:init', payload: { ...initial, theme: 'light' } })
    await client.ready({ capabilities: { inGameRetry: true } })
    await vi.waitFor(() => expect(received).toEqual([
      { type: 'game:event', payload: { name: 'first', payload: { count: 1 } } },
      { type: 'game:ready', payload: { capabilities: { inGameCooldown: true, inGameRetry: false, customExit: false } } },
      { type: 'game:exit', payload: { reason: 'user_cancel', message: '返回宿主' } },
    ]))
    expect(client.getContext()?.theme).toBe('dark')
  })

  it('使用 ArkWeb 的 JSON 字符串收发握手、初始化和就绪消息', async () => {
    const { client, init, received, parent } = setup({ native: true })
    const ready = client.ready()
    await init()
    expect((await ready).sessionId).toBe('test-session')
    expect(parent.postMessage).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(received).toEqual([
      JSON.stringify({ type: 'game:ready', payload: { capabilities: { inGameCooldown: false, inGameRetry: false, customExit: false } } }),
    ]))
  })

  it('切换到新会话后重发能力，忽略旧会话且拒绝其未完成请求', async () => {
    const { client, parent, init, connect } = setup()
    const ready = client.ready({ capabilities: { inGameRetry: true, customExit: true } })
    await init()
    await ready
    const pending = expect(client.submit({ outcome: 'passed' })).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
    const next = new MessageChannel()
    ports.push(next.port1, next.port2)
    const received = vi.fn()
    next.port1.onmessage = (event) => received(event.data)
    connect(next.port2, parent, 'replacement')
    const newContext = { ...context(), sessionId: 'replacement' }
    next.port1.postMessage({ type: 'host:init', payload: newContext })
    await pending
    await expect(client.ready()).resolves.toEqual(newContext)
    await vi.waitFor(() => expect(received).toHaveBeenCalledExactlyOnceWith({
      type: 'game:ready', payload: { capabilities: { inGameCooldown: false, inGameRetry: true, customExit: true } },
    }))
    const stale = new MessageChannel()
    ports.push(stale.port1, stale.port2)
    connect(stale.port2, parent, 'test-session')
    expect(client.getContext()).toEqual(newContext)
  })

  it('订阅并取消上下文与状态通知，保留最新快照', async () => {
    const { client, init, post } = setup()
    const contextListener = vi.fn()
    const stateListener = vi.fn()
    const unsubscribe = [client.onContextChange(contextListener), client.onStateChange(stateListener)]
    await init()
    post({ type: 'host:contextUpdate', payload: { muted: true, mode: 'preview', config: { level: 2 } } })
    const state = currentState({ locked: true, wrongCount: 2 })
    post({ type: 'host:stateUpdate', payload: state })
    await vi.waitFor(() => expect(stateListener).toHaveBeenLastCalledWith(state))
    expect(contextListener).toHaveBeenCalledTimes(2)
    expect(client.getContext()).toMatchObject({ muted: true, mode: 'preview', config: { level: 2 }, state })
    unsubscribe.forEach((stop) => stop())
    post({ type: 'host:stateUpdate', payload: currentState() })
    post({ type: 'host:contextUpdate', payload: { theme: 'light' } })
    await vi.waitFor(() => expect(client.getContext()?.theme).toBe('light'))
    expect(contextListener).toHaveBeenCalledTimes(2)
    expect(stateListener).toHaveBeenCalledTimes(2)
  })

  it('拒绝并发，按 requestId 接收回包并在答错时同步校时后的冷却', async () => {
    const { client, received, init, post } = setup()
    const listener = vi.fn()
    await init()
    client.onStateChange(listener)
    const failed = client.submit({ outcome: 'failed' })
    await expect(client.submit({ outcome: 'passed' })).rejects.toMatchObject({ code: 'SUBMIT_IN_PROGRESS' })
    await vi.waitFor(() => expect(received).toHaveLength(1))
    const now = Date.now() + 120_000
    const state = currentState({ wrongCount: 1, serverTime: new Date(now).toISOString(), cooldownUntil: new Date(now + 10_000).toISOString() })
    const data = { ...state, result: 'incorrect' as const, hostWillClose: false }
    post({ type: 'host:response', requestId: 'unrelated', ok: true, data: { ...data, result: 'correct' } })
    post({ type: 'host:response', requestId: 'test-session:1', ok: true, data })
    await expect(failed).resolves.toEqual(data)
    expect(listener).toHaveBeenCalledExactlyOnceWith(state)
    expect(client.getRemainingCooldownMs()).toBeGreaterThan(9000)
    expect(client.isCoolingDown()).toBe(true)
    await expect(client.submit({ outcome: 'passed' })).resolves.toMatchObject({ result: 'rejected', reason: 'COOLING_DOWN' })
    expect(received).toHaveLength(1)
    const locked = currentState({ wrongCount: 2, locked: true })
    post({ type: 'host:stateUpdate', payload: locked })
    await vi.waitFor(() => expect(client.isLocked()).toBe(true))
    await expect(client.submit({ outcome: 'passed' })).resolves.toMatchObject({ result: 'rejected', reason: 'LOCKED' })
    post({ type: 'host:stateUpdate', payload: currentState() })
    await vi.waitFor(() => expect(client.isLocked()).toBe(false))
    const passed = client.submit({ outcome: 'passed', score: 400 })
    post({ type: 'host:response', requestId: 'test-session:2', ok: true, data: { ...currentState(), result: 'correct', hostWillClose: true } })
    await expect(passed).resolves.toMatchObject({ result: 'correct', hostWillClose: true })
  })

  it('透传宿主错误和超时，清理进行中的请求以允许重试', async () => {
    const { client, init, post } = setup({ submitTimeoutMs: 80 })
    await expect(client.submit({ outcome: 'passed' })).rejects.toMatchObject({ code: 'NOT_READY' })
    await init()
    const first = client.submit({ outcome: 'passed' })
    post({ type: 'host:response', requestId: 'test-session:1', ok: false, error: { code: 'BUSY', message: '宿主忙碌' } })
    await expect(first).rejects.toMatchObject({ code: 'BUSY', message: '宿主忙碌' })
    await expect(client.submit({ outcome: 'passed' })).rejects.toMatchObject({ code: 'SUBMIT_TIMEOUT' })
    const third = client.submit({ outcome: 'passed' })
    post({ type: 'host:response', requestId: 'test-session:3', ok: true, data: { ...currentState(), result: 'correct', hostWillClose: false } })
    await expect(third).resolves.toMatchObject({ result: 'correct' })
  })
})

const exitMethod = JSAPI_METHODS.UI_REQUEST_EXIT
const jsapiContext = (methods: string[] = [exitMethod]): StarwardHostContext => (
  { ...context(), jsapi: { version: JSAPI_VERSION, methods } }
)
const jsapiReply = (requestId: string, data: Record<string, unknown>) => (
  { type: 'host:jsapiResponse', requestId, ok: true, data } as const
)

describe('SDK JSAPI 桥接', () => {
  it('从初始化清单读取方法，更新消息和调用方不能改写已协商的支持能力', async () => {
    const { client, init, postRaw } = setup()
    expect(client.jsapi.canIUse(exitMethod)).toBe(false)
    expect(client.jsapi.listSupportedMethods()).toEqual([])
    await expect(client.requestExit()).rejects.toMatchObject({ code: 'NOT_READY' })
    await init(jsapiContext([exitMethod, 'device.vibrate']))
    expect(client.jsapi.canIUse(exitMethod)).toBe(true)
    expect(client.jsapi.canIUse('ui.share')).toBe(false)
    client.jsapi.listSupportedMethods().pop()
    client.getContext()?.jsapi?.methods.pop()
    postRaw({ type: 'host:contextUpdate', payload: { jsapi: { version: 1, methods: ['ui.share'] } } })
    postRaw({ type: 'host:contextUpdate', payload: { theme: 'light' } })
    await vi.waitFor(() => expect(client.getContext()?.theme).toBe('light'))
    expect(client.jsapi.listSupportedMethods()).toEqual([exitMethod, 'device.vibrate'])
    await expect(client.jsapi.invoke('ui.share')).rejects.toMatchObject({ code: 'UNSUPPORTED_JSAPI' })
  })

  it('按标识处理乱序的并发 JSAPI 和结算回包，允许调用清单里的扩展方法', async () => {
    const { client, init, received, post } = setup()
    await init(jsapiContext([exitMethod, 'device.vibrate']))
    const first = client.jsapi.invoke(exitMethod, {})
    expectTypeOf(first).toEqualTypeOf<ReturnType<typeof client.requestExit>>()
    const second = client.requestExit()
    const extension = client.jsapi.invoke('device.vibrate', { duration: 20 })
    const submit = client.submit({ outcome: 'passed' })
    await vi.waitFor(() => expect(received).toHaveLength(4))
    expect(received.map(parseGameMessage)).toEqual([
      { type: 'game:jsapi', requestId: 'jsapi:1', payload: { method: exitMethod, params: {} } },
      { type: 'game:jsapi', requestId: 'jsapi:2', payload: { method: exitMethod } },
      { type: 'game:jsapi', requestId: 'jsapi:3', payload: { method: 'device.vibrate', params: { duration: 20 } } },
      { type: 'game:submit', requestId: 'test-session:1', payload: { outcome: 'passed' } },
    ])
    const result = { ...currentState(), result: 'correct', hostWillClose: false } as const
    post(jsapiReply('test-session:1', { outcome: 'closed' }))
    post({ type: 'host:response', requestId: 'jsapi:1', ok: true, data: result })
    post(jsapiReply('jsapi:2', { outcome: 'confirm_shown' }))
    post({ type: 'host:response', requestId: 'test-session:1', ok: true, data: result })
    post(jsapiReply('jsapi:3', { duration: 20 }))
    post(jsapiReply('jsapi:1', { outcome: 'closed' }))
    await expect(Promise.all([first, second, extension, submit])).resolves.toEqual([
      { outcome: 'closed' }, { outcome: 'confirm_shown' }, { duration: 20 }, result,
    ])
  })

  it('逐次清理超时，忽略迟到的响应并保留同会话其他请求', async () => {
    const { client, init, post } = setup({ jsapiTimeoutMs: 80 })
    await init(jsapiContext())
    vi.useFakeTimers()
    const expired = expect(client.requestExit()).rejects.toMatchObject({ code: 'JSAPI_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(40)
    const concurrent = client.requestExit()
    await vi.advanceTimersByTimeAsync(40)
    await expired
    const retry = client.requestExit()
    post(jsapiReply('jsapi:1', { outcome: 'closed' }))
    post(jsapiReply('jsapi:2', { outcome: 'confirm_shown' }))
    post(jsapiReply('jsapi:3', { outcome: 'confirm_shown' }))
    await expect(Promise.all([concurrent, retry])).resolves.toEqual([{ outcome: 'confirm_shown' }, { outcome: 'confirm_shown' }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('切换会话时清理全部待决请求和旧方法清单', async () => {
    const { client, parent, init, connect, post } = setup()
    await init(jsapiContext())
    const first = expect(client.requestExit()).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
    const second = expect(client.requestExit()).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
    const replacement = new MessageChannel()
    ports.push(replacement.port1, replacement.port2)
    connect(replacement.port2, parent, '下一会话')
    await Promise.all([first, second])
    expect(client.jsapi.listSupportedMethods()).toEqual([])
    await expect(client.requestExit()).rejects.toMatchObject({ code: 'NOT_READY' })
    post(jsapiReply('jsapi:3', { outcome: 'closed' }))
    const ready = client.ready()
    replacement.port1.postMessage({ type: 'host:init', payload: { ...jsapiContext(), sessionId: '下一会话' } })
    await ready
    const retry = client.requestExit()
    replacement.port1.postMessage(jsapiReply('jsapi:3', { outcome: 'confirm_shown' }))
    await expect(retry).resolves.toEqual({ outcome: 'confirm_shown' })
  })

  it('校验参数和方法返回值，并透传合法宿主错误', async () => {
    const { client, init, received, post, postRaw } = setup()
    await init(jsapiContext())
    await expect(Reflect.apply(client.jsapi.ui.requestExit, null, [{ skipConfirm: true }])).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    await expect(Reflect.apply(client.jsapi.invoke, null, [exitMethod, { skipConfirm: false }])).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    expect(received).toEqual([])
    const malformed = client.requestExit()
    postRaw({ ...jsapiReply('jsapi:1', {}), error: { code: 'INTERNAL_ERROR', message: '处理错误' } })
    await expect(malformed).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    const invalid = client.requestExit()
    post(jsapiReply('jsapi:2', { outcome: 'delegated' }))
    await expect(invalid).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    const refused = client.requestExit()
    post({ type: 'host:jsapiResponse', requestId: 'jsapi:3', ok: false, error: { code: 'DISALLOWED', message: '当前不可用' } })
    await expect(refused).rejects.toMatchObject({ code: 'DISALLOWED', message: '当前不可用' })
  })

  it('仅为省略清单的旧宿主发送兼容退出事件', async () => {
    const { client, init, received } = setup()
    await init()
    await expect(client.jsapi.invoke(exitMethod)).rejects.toMatchObject({ code: 'UNSUPPORTED_JSAPI' })
    await expect(client.jsapi.ui.requestExit()).resolves.toEqual({ outcome: 'delegated' })
    await vi.waitFor(() => expect(received).toEqual([{ type: 'game:event', payload: { name: 'exit_requested' } }]))
    const modern = setup()
    await modern.init(jsapiContext([]))
    await expect(modern.client.requestExit()).rejects.toMatchObject({ code: 'UNSUPPORTED_JSAPI' })
    expect(modern.received).toEqual([])
  })

  it('通过 ArkWeb 字符串通道收发正式退出请求', async () => {
    const { client, init, received, post } = setup({ native: true })
    await init(jsapiContext())
    const result = client.jsapi.ui.requestExit()
    await vi.waitFor(() => expect(received).toEqual([
      JSON.stringify({ type: 'game:jsapi', requestId: 'jsapi:1', payload: { method: exitMethod } }),
    ]))
    post(jsapiReply('jsapi:1', { outcome: 'confirm_shown' }))
    await expect(result).resolves.toEqual({ outcome: 'confirm_shown' })
  })
})

describe('模拟宿主判题', () => {
  it('结合三类判题规则、冷却能力与锁定状态生成回包', () => {
    const sim = createSimulation()
    sim.configure({ ...defaultSimulationSettings, judgeMode: 'score', minScore: 300, penalty: 'cooldown' })
    expect(sim.submit({ outcome: 'passed', score: 299 }, {}, true)).toMatchObject({ result: 'incorrect', hostWillClose: true })
    expect(sim.submit({ outcome: 'passed', score: 300 }, {}, true)).toMatchObject({ result: 'rejected', reason: 'COOLING_DOWN' })
    sim.reset()
    expect(sim.submit({ outcome: 'failed' }, { inGameCooldown: true }, true)).toMatchObject({ result: 'incorrect', hostWillClose: false })
    sim.reset()
    sim.configure({ ...defaultSimulationSettings, judgeMode: 'answer', answer: '星', penalty: 'lock' })
    expect(sim.submit({ outcome: 'failed' }, {}, true)).toMatchObject({ wrongCount: 1, locked: false })
    expect(sim.submit({ outcome: 'passed', answer: '月' }, {}, true)).toMatchObject({ wrongCount: 2, locked: true })
    expect(sim.submit({ outcome: 'passed', answer: '星' }, {}, true)).toMatchObject({ result: 'rejected', reason: 'LOCKED' })
    sim.reset()
    expect(sim.submit({ outcome: 'failed', answer: '星' }, {}, true)).toMatchObject({ result: 'correct' })
    sim.reset()
    sim.configure(defaultSimulationSettings)
    expect(sim.submit({ outcome: 'passed' }, {}, true)).toMatchObject({ result: 'correct' })
    expect(sim.submit({ outcome: 'passed' }, {}, true)).toMatchObject({ result: 'already_completed' })
  })
})
