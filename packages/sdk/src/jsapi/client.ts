import {
  JSAPI_METHODS, isEmptyJsapiParams, isJsapiRequestPayload, isJsapiResponse, isUiRequestExitHostResult,
} from '@starward/minigame-protocol'
import type { StarwardJsapiManifest, StarwardJsapiMethod, StarwardJsapiRequest } from '@starward/minigame-protocol'
import { StarwardGameError } from '../error.js'
import type { StarwardJsapiClient, StarwardJsapiInvokeParams, StarwardJsapiInvokeResult } from './types.js'

const validators = {
  [JSAPI_METHODS.UI_REQUEST_EXIT]: { params: isEmptyJsapiParams, result: isUiRequestExitHostResult },
} satisfies Record<StarwardJsapiMethod, { params(value: unknown): boolean; result(value: unknown): boolean }>

type PendingRequest = {
  method: string
  resolve: (data: Record<string, unknown> | undefined) => void
  reject: (error: StarwardGameError) => void
  timer: ReturnType<typeof setTimeout>
}

function getValidators(method: string) {
  return Object.hasOwn(validators, method) ? validators[method as StarwardJsapiMethod] : undefined
}

export function createJsapiClient(send: (message: StarwardJsapiRequest) => void, timeoutMs = 15_000) {
  const pending = new Map<string, PendingRequest>()
  let initialized = false
  let methods: Set<string> | undefined
  let sequence = 0

  const canIUse: StarwardJsapiClient['canIUse'] = (method) => methods?.has(method) ?? false

  function takePending(requestId: string): PendingRequest | undefined {
    const request = pending.get(requestId)
    if (request) {
      pending.delete(requestId)
      clearTimeout(request.timer)
    }
    return request
  }

  async function invoke<Method extends string>(
    method: Method, ...[params]: StarwardJsapiInvokeParams<Method>
  ): Promise<StarwardJsapiInvokeResult<Method>> {
    if (!initialized) throw new StarwardGameError('NOT_READY', '请等待宿主初始化后再调用 JSAPI。')
    if (!canIUse(method)) throw new StarwardGameError('UNSUPPORTED_JSAPI', `宿主未声明支持 ${method}。`)
    const payload = params === undefined ? { method } : { method, params }
    if (!isJsapiRequestPayload(payload) || getValidators(method)?.params(params) === false) {
      throw new StarwardGameError('INVALID_PARAMS', `${method} 的调用参数无效。`)
    }

    const requestId = `jsapi:${++sequence}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        takePending(requestId)?.reject(new StarwardGameError('JSAPI_TIMEOUT', `${method} 的宿主响应超时。`))
      }, timeoutMs)
      pending.set(requestId, {
        method, timer, reject,
        resolve: (data) => resolve(data as StarwardJsapiInvokeResult<Method>),
      })
      try { send({ type: 'game:jsapi', requestId, payload }) } catch {
        takePending(requestId)?.reject(new StarwardGameError('INTERNAL_ERROR', `${method} 的请求发送失败。`))
      }
    })
  }

  return {
    canIUse,
    listSupportedMethods: () => Array.from(methods ?? []),
    isLegacyHost: () => initialized && methods === undefined,
    invoke,
    initialize(manifest: StarwardJsapiManifest | undefined) {
      initialized = true
      methods = manifest && new Set(manifest.methods)
    },
    resetSession() {
      initialized = false
      methods = undefined
      for (const requestId of pending.keys()) {
        takePending(requestId)?.reject(new StarwardGameError('SESSION_CHANGED', '宿主连接已切换，请重新调用 JSAPI。'))
      }
    },
    handleResponse(message: Record<string, unknown>) {
      if (typeof message.requestId !== 'string') return
      const request = takePending(message.requestId)
      if (!request) return
      if (!isJsapiResponse(message)) {
        request.reject(new StarwardGameError('INVALID_RESPONSE', '宿主返回的 JSAPI 响应格式无效。'))
      } else if (!message.ok) {
        request.reject(new StarwardGameError(message.error.code, message.error.message))
      } else if (getValidators(request.method)?.result(message.data) === false) {
        request.reject(new StarwardGameError('INVALID_RESPONSE', `宿主返回的 ${request.method} 结果无效。`))
      } else {
        request.resolve(message.data)
      }
    },
  }
}
