import { afterEach, describe, expect, it, vi } from 'vitest'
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
afterEach(() => { for (const port of ports.splice(0)) port.close() })

function setup({ native = false, submitTimeoutMs = 1000 } = {}) {
  const bus = new EventTarget()
  const parent = { postMessage: vi.fn() }
  const browser = { parent, location: { search: '?starwardMock=0' }, addEventListener: bus.addEventListener.bind(bus) }
  if (native) Object.assign(browser, { parent: browser })
  const client = createStarwardGameClient({ window: browser as unknown as Window, submitTimeoutMs })
  const { port1, port2 } = new MessageChannel()
  ports.push(port1, port2)
  const received: unknown[] = []
  port1.onmessage = (event: MessageEvent<unknown>) => received.push(event.data)
  const connect = (port = port2, from: unknown = native ? null : parent, sessionId = 'test-session') => {
    const handshake = { type: 'starward:connect', protocolVersion: 1, sessionId }
    const event = Object.assign(new Event('message'), { data: native ? JSON.stringify(handshake) : handshake, ports: [port], source: from })
    bus.dispatchEvent(event)
  }
  const post = (message: HostToGameMessage) => port1.postMessage(native ? JSON.stringify(message) : message)
  const init = async (payload = context()) => {
    connect()
    post({ type: 'host:init', payload })
    await vi.waitFor(() => expect(client.getContext()).toEqual(payload))
  }
  return { client, parent, received, connect, init, post }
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
      { type: 'game:ready', payload: { capabilities: { inGameCooldown: true, inGameRetry: false } } },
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
      JSON.stringify({ type: 'game:ready', payload: { capabilities: { inGameCooldown: false, inGameRetry: false } } }),
    ]))
  })

  it('切换到新会话后重发能力，忽略旧会话且拒绝其未完成请求', async () => {
    const { client, parent, init, connect } = setup()
    const ready = client.ready({ capabilities: { inGameRetry: true } })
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
      type: 'game:ready', payload: { capabilities: { inGameCooldown: false, inGameRetry: true } },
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
