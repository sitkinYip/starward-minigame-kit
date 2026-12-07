import { describe, expect, it } from 'vitest'
import {
  JSAPI_ERROR_CODES, JSAPI_METHODS, JSAPI_VERSION, PROTOCOL_VERSION, isEmptyJsapiParams, isJsapiManifest,
  isJsapiMethodName, isJsapiRequestPayload, isJsapiResponse, parseGameMessage, parseHostMessage,
} from '../src/index.js'

const method = JSAPI_METHODS.UI_REQUEST_EXIT
const manifest = { version: JSAPI_VERSION, methods: [method, 'device.vibrate'] }
const context = {
  protocolVersion: PROTOCOL_VERSION, sessionId: '会话', mode: 'play', theme: 'dark', muted: false, reducedMotion: false,
  safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, config: {}, rules: { hasPenalty: false, judgeMode: 'result' },
  state: { wrongCount: 0, cooldownUntil: null, locked: false, serverTime: '2026-04-12T08:00:00Z' },
}

describe('JSAPI 协议', () => {
  it('保持协议版本并且只在初始快照声明 JSAPI', () => {
    expect(PROTOCOL_VERSION).toBe(1)
    const init = { type: 'host:init', payload: { ...context, jsapi: manifest } }
    expect(parseHostMessage(init)).toEqual(init)
    expect(parseHostMessage({ type: 'host:init', payload: context })).toEqual({ type: 'host:init', payload: context })
    expect(parseHostMessage({ type: 'host:contextUpdate', payload: { jsapi: manifest } })).toBeNull()
  })

  it.each([null, { version: 2, methods: [method] }, { version: 1, methods: method },
    { version: 1, methods: [1] }, { version: 1, methods: ['ui'] }, { version: 1, methods: Array(1) },
  ])('拒绝非法能力清单 %#', (jsapi) => {
    expect(isJsapiManifest(jsapi)).toBe(false)
    expect(parseHostMessage({ type: 'host:init', payload: { ...context, jsapi } })).toBeNull()
  })

  it('校验方法名与请求标识的语法和长度边界', () => {
    expect(isJsapiManifest({ version: 1, methods: [] })).toBe(true)
    for (const name of [method, 'ui2.media.playSound', `ui.${'a'.repeat(77)}`]) expect(isJsapiMethodName(name)).toBe(true)
    for (const name of ['ui', 'UI.requestExit', 'ui.RequestExit', 'ui.request_exit', 'ui..exit', 'ui.exit\n', 'ui.0exit', ' ui.exit', `ui.${'a'.repeat(78)}`]) {
      expect(isJsapiMethodName(name)).toBe(false)
      expect(isJsapiRequestPayload({ method: name })).toBe(false)
    }
    const request = { type: 'game:jsapi', requestId: 'x'.repeat(100), payload: { method, params: {} } }
    const response = { type: 'host:jsapiResponse', requestId: request.requestId, ok: true }
    expect(parseGameMessage(request)).toEqual(request)
    expect(parseHostMessage(response)).toEqual(response)
    for (const requestId of [undefined, '', ' ', 1, 'x'.repeat(101)]) {
      expect(parseGameMessage({ ...request, requestId })).toBeNull()
      expect(parseHostMessage({ ...response, requestId })).toBeNull()
    }
  })

  it('区分通用对象载荷与退出方法的空参数约定', () => {
    for (const params of [undefined, {}, Object.create(null)]) {
      expect(isJsapiRequestPayload({ method, params })).toBe(true)
      expect(isEmptyJsapiParams(params)).toBe(true)
    }
    for (const params of [null, [], '退出', false, new Map()]) {
      expect(isJsapiRequestPayload({ method, params })).toBe(false)
      expect(isEmptyJsapiParams(params)).toBe(false)
    }
    expect(isJsapiRequestPayload({ method, params: { skipConfirm: false } })).toBe(true)
    expect(isEmptyJsapiParams({ skipConfirm: false })).toBe(false)
    expect(isEmptyJsapiParams({ [Symbol()]: true })).toBe(false)
    expect(isEmptyJsapiParams(Object.defineProperty({}, 'skipConfirm', { value: true }))).toBe(false)
  })

  it('校验响应结果对象和每个标准错误码', () => {
    const response = { type: 'host:jsapiResponse', requestId: '请求' }
    expect(parseHostMessage({ ...response, ok: true, data: { outcome: 'closed' } })).toMatchObject({ ok: true })
    for (const code of JSAPI_ERROR_CODES) {
      const message = { ...response, ok: false, error: { code, message: '调用失败' } }
      expect(isJsapiResponse(message)).toBe(true)
      expect(parseHostMessage(message)).toEqual(message)
    }
    for (const payload of [
      { ok: 1 }, { ok: true, data: [] }, { ok: false }, { ok: true, error: undefined },
      { ok: true, error: { code: 'INTERNAL_ERROR', message: '调用失败' } },
      { ok: false, error: { code: 'UNKNOWN', message: '调用失败' } },
      { ok: false, error: { code: 'INVALID_PARAMS', message: 1 } },
    ]) {
      expect(isJsapiResponse({ ...response, ...payload })).toBe(false)
      expect(parseHostMessage({ ...response, ...payload })).toBeNull()
    }
  })
})

describe('启动退出能力', () => {
  it('兼容省略 customExit 的游戏，并保留显式布尔值', () => {
    const declared = { inGameCooldown: false, inGameRetry: true }
    const ready = (capabilities: object) => ({ type: 'game:ready', payload: { capabilities } })
    expect(parseGameMessage(ready(declared))).toEqual(ready({ ...declared, customExit: false }))
    for (const customExit of [true, false]) {
      const message = ready({ ...declared, customExit })
      expect(parseGameMessage(message)).toEqual(message)
    }
    for (const customExit of [undefined, null, 0, 'true', {}]) expect(parseGameMessage(ready({ ...declared, customExit }))).toBeNull()
    expect(parseGameMessage(ready({ inGameRetry: true, customExit: true }))).toBeNull()
    expect(parseGameMessage(ready({ inGameCooldown: false, customExit: true }))).toBeNull()
  })
})
