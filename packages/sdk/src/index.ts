import {
  BOOT_MESSAGE_TYPE, PROTOCOL_VERSION, computeRemainingCooldownMs, computeServerTimeOffsetMs,
  isRecord, isSubmitPayload, parseConnectMessage, parseHostMessage,
} from '@starward/minigame-protocol'
import type {
  GameToHostMessage, StarwardExitReason, StarwardGameCapabilities, StarwardHostContext,
  StarwardHostState, StarwardSubmitAck, StarwardSubmitPayload, StarwardUiRequestExitResult,
} from '@starward/minigame-protocol'
import { StarwardGameError } from './error.js'
import { createJsapi } from './jsapi/index.js'
import type { StarwardJsapiClient } from './jsapi/index.js'
import { startMockHost } from './mock-host.js'

export type {
  StarwardGameCapabilities, StarwardHostContext, StarwardHostState, StarwardSubmitAck, StarwardSubmitPayload, StarwardUiRequestExitResult,
}
export type * from './jsapi/index.js'
export { StarwardGameError } from './error.js'

export type StarwardGameClient = {
  jsapi: StarwardJsapiClient
  ready(options?: { capabilities?: StarwardGameCapabilities }): Promise<StarwardHostContext>
  getContext(): StarwardHostContext | null
  onContextChange(listener: (context: StarwardHostContext) => void): () => void
  onStateChange(listener: (state: StarwardHostState) => void): () => void
  submit(payload: StarwardSubmitPayload): Promise<StarwardSubmitAck>
  requestExit(): Promise<StarwardUiRequestExitResult>
  exit(reason?: StarwardExitReason, message?: string): void
  emitEvent(name: string, payload?: Record<string, unknown>): void
  getRemainingCooldownMs(): number
  isCoolingDown(): boolean
  isLocked(): boolean
}

type Connection = { port: MessagePort; sessionId: string; native: boolean; mock: boolean }
type PendingSubmit = {
  id: string
  resolve: (ack: StarwardSubmitAck) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

function decode(data: unknown): unknown {
  if (typeof data !== 'string') return data
  try { return JSON.parse(data) } catch { return null }
}

function notify<T>(listeners: Set<(value: T) => void>, value: T): void {
  for (const listener of listeners) {
    try { listener(value) } catch (error) { console.error('Starward 订阅回调执行失败。', error) }
  }
}

export function createStarwardGameClient(
  options: { window?: Window | null; submitTimeoutMs?: number; jsapiTimeoutMs?: number } = {},
): StarwardGameClient {
  const browser = options.window === undefined ? (typeof window === 'undefined' ? null : window) : options.window
  const contextListeners = new Set<(context: StarwardHostContext) => void>()
  const stateListeners = new Set<(state: StarwardHostState) => void>()
  const waiting: Array<(context: StarwardHostContext) => void> = []
  const queued: GameToHostMessage[] = []
  const realSessions = new Set<string>()
  let context: StarwardHostContext | null = null
  let connection: Connection | undefined
  let offset = 0
  let capabilities: Required<StarwardGameCapabilities> | undefined
  let pending: PendingSubmit | undefined
  let sequence = 0
  let mockTimer: ReturnType<typeof setTimeout> | undefined
  let stopMock: (() => void) | undefined
  const jsapi = createJsapi(send, options.jsapiTimeoutMs)

  function send(message: GameToHostMessage): void {
    if (!connection) throw new StarwardGameError('NOT_READY', '游戏尚未连接宿主。')
    connection.port.postMessage(connection.native ? JSON.stringify(message) : message)
  }

  function sendOrQueue(message: GameToHostMessage): void {
    if (context) send(message)
    else queued.push(message)
  }

  function applyState(state: StarwardHostState): void {
    if (!context) return
    offset = computeServerTimeOffsetMs(state.serverTime)
    context = { ...context, state }
    notify(stateListeners, state)
  }

  function takePending(): PendingSubmit | undefined {
    const request = pending
    pending = undefined
    if (request) clearTimeout(request.timer)
    return request
  }

  function connect(next: Connection): void {
    if (connection?.port === next.port) return
    if (!next.mock && realSessions.has(next.sessionId)) {
      next.port.close()
      return
    }
    connection?.port.close()
    if (!next.mock) {
      realSessions.add(next.sessionId)
      clearTimeout(mockTimer)
      stopMock?.()
      stopMock = undefined
    }
    if (context && capabilities) queued.unshift({ type: 'game:ready', payload: { capabilities } })
    context = null
    takePending()?.reject(new StarwardGameError('SESSION_CHANGED', '宿主连接已切换，请重新提交。'))
    jsapi.resetSession()
    connection = next
    next.port.onmessage = (event: MessageEvent<unknown>) => {
      if (connection !== next) return
      const raw = decode(event.data)
      if (context && isRecord(raw) && raw.type === 'host:jsapiResponse') {
        jsapi.handleResponse(raw)
        return
      }
      const message = parseHostMessage(raw)
      if (!message) return
      if (message.type === 'host:init') {
        if (context || message.payload.sessionId !== next.sessionId) return
        context = message.payload
        jsapi.initialize(context.jsapi)
        offset = computeServerTimeOffsetMs(context.state.serverTime)
        for (const outgoing of queued.splice(0)) {
          try { send(outgoing) } catch (error) { console.error('Starward 缓冲消息发送失败。', error) }
        }
        for (const resolve of waiting.splice(0)) resolve(context)
        notify(contextListeners, context)
        notify(stateListeners, context.state)
      } else if (context && message.type === 'host:contextUpdate') {
        context = { ...context, ...message.payload }
        notify(contextListeners, context)
      } else if (context && message.type === 'host:stateUpdate') {
        applyState(message.payload)
      } else if (context && message.type === 'host:response' && pending?.id === message.requestId) {
        const request = takePending()!
        if (!message.ok || !message.data) {
          request.reject(new StarwardGameError(message.error?.code ?? 'INVALID_RESPONSE', message.error?.message ?? '宿主未返回有效的结算结果。'))
          return
        }
        const { wrongCount, cooldownUntil, locked, serverTime } = message.data
        applyState({ wrongCount, cooldownUntil, locked, serverTime })
        request.resolve(message.data)
      }
    }
    next.port.start()
  }

  if (browser) {
    const framed = browser.parent && browser.parent !== browser
    browser.addEventListener('message', (event: MessageEvent<unknown>) => {
      const native = typeof event.data === 'string'
      if (framed ? native || event.source !== browser.parent : !native || (event.source !== null && event.source !== browser)) return
      const message = parseConnectMessage(decode(event.data))
      const port = event.ports[0]
      if (message && port) connect({ port, sessionId: message.sessionId, native, mock: false })
    })
    if (framed) browser.parent.postMessage({ type: BOOT_MESSAGE_TYPE, protocolVersion: PROTOCOL_VERSION }, '*')
    const mode = new URLSearchParams(browser.location.search).get('starwardMock')
    if (mode !== '0' && (!framed || mode === '1')) {
      mockTimer = setTimeout(() => {
        if (connection) return
        const mock = startMockHost(browser)
        stopMock = mock.stop
        connect({ port: mock.port, sessionId: mock.sessionId, native: false, mock: true })
      }, 300)
    }
  }

  const getRemainingCooldownMs = () => computeRemainingCooldownMs(context?.state.cooldownUntil ?? null, offset)

  return {
    jsapi: jsapi.client,
    ready(options) {
      if (!capabilities) {
        capabilities = {
          inGameCooldown: options?.capabilities?.inGameCooldown ?? false,
          inGameRetry: options?.capabilities?.inGameRetry ?? false,
          customExit: options?.capabilities?.customExit ?? false,
        }
        sendOrQueue({ type: 'game:ready', payload: { capabilities } })
      }
      return context ? Promise.resolve(context) : new Promise((resolve) => waiting.push(resolve))
    },
    getContext: () => context,
    onContextChange(listener) { contextListeners.add(listener); return () => { contextListeners.delete(listener) } },
    onStateChange(listener) { stateListeners.add(listener); return () => { stateListeners.delete(listener) } },
    async submit(payload) {
      if (pending) throw new StarwardGameError('SUBMIT_IN_PROGRESS', '已有一次提交正在处理。')
      if (!context) throw new StarwardGameError('NOT_READY', '请等待宿主初始化后再提交。')
      if (!isSubmitPayload(payload)) throw new StarwardGameError('INVALID_PAYLOAD', '提交数据格式无效。')
      if (context.state.locked || getRemainingCooldownMs() > 0) {
        return {
          ...context.state, serverTime: new Date(Date.now() + offset).toISOString(), result: 'rejected',
          reason: context.state.locked ? 'LOCKED' : 'COOLING_DOWN', hostWillClose: false,
        }
      }
      const requestId = `${context.sessionId}:${++sequence}`
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          takePending()?.reject(new StarwardGameError('SUBMIT_TIMEOUT', '宿主响应超时，请稍后重试。'))
        }, options.submitTimeoutMs ?? 15_000)
        pending = { id: requestId, resolve, reject, timer }
        try { send({ type: 'game:submit', requestId, payload }) } catch (error) {
          takePending()
          reject(error)
        }
      })
    },
    requestExit: jsapi.client.ui.requestExit,
    exit(reason, message) { sendOrQueue({ type: 'game:exit', payload: { reason, message } }) },
    emitEvent(name, payload) { sendOrQueue({ type: 'game:event', payload: { name, payload } }) },
    getRemainingCooldownMs,
    isCoolingDown: () => getRemainingCooldownMs() > 0,
    isLocked: () => context?.state.locked ?? false,
  }
}

export const StarwardGame = createStarwardGameClient()
export default StarwardGame
