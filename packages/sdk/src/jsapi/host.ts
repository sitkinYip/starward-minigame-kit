import {
  JSAPI_METHODS, JSAPI_VERSION, isEmptyJsapiParams, isJsapiMethodName, isJsapiRequestId, isRecord,
} from '@starward/minigame-protocol'
import type {
  StarwardJsapiError, StarwardJsapiManifest, StarwardJsapiMethod, StarwardJsapiMethodMap,
  StarwardJsapiRequest, StarwardJsapiResponse, StarwardMode, StarwardUiRequestExitHostResult,
} from '@starward/minigame-protocol'

type Reply = { ok: true; data: Record<string, unknown> } | { ok: false; error: StarwardJsapiError }

function invalidParams(method: string) {
  return { ok: false, error: { code: 'INVALID_PARAMS', message: `${method} 的调用参数无效。` } } as const
}

export function createSimulationJsapi(getMode: () => StarwardMode, showExitConfirmation: () => void) {
  const methods = new Map<string, (params: unknown) => Reply>()

  function register<Method extends StarwardJsapiMethod>(
    method: Method,
    validate: (params: unknown) => params is StarwardJsapiMethodMap[Method]['params'],
    handle: (params: StarwardJsapiMethodMap[Method]['params']) => StarwardJsapiMethodMap[Method]['result'],
  ) {
    methods.set(method, (params) => {
      if (!validate(params)) return invalidParams(method)
      return { ok: true, data: handle(params) }
    })
  }

  function requestExit(): StarwardUiRequestExitHostResult {
    if (getMode() !== 'play') return { outcome: 'closed' }
    showExitConfirmation()
    return { outcome: 'confirm_shown' }
  }

  register(JSAPI_METHODS.UI_REQUEST_EXIT, isEmptyJsapiParams, requestExit)
  const manifest: StarwardJsapiManifest = { version: JSAPI_VERSION, methods: Array.from(methods.keys()) }

  return {
    manifest,
    requestExit,
    rejectMalformedParams(raw: unknown): StarwardJsapiResponse | undefined {
      if (!isRecord(raw) || raw.type !== 'game:jsapi' || !isJsapiRequestId(raw.requestId) || !isRecord(raw.payload)) return
      const { method, params } = raw.payload
      if (isJsapiMethodName(method) && params !== undefined && !isRecord(params)) {
        return { type: 'host:jsapiResponse', requestId: raw.requestId, ...invalidParams(method) }
      }
    },
    dispatch({ requestId, payload }: StarwardJsapiRequest): StarwardJsapiResponse {
      const response = { type: 'host:jsapiResponse', requestId } as const
      const handle = methods.get(payload.method)
      if (!handle) return { ...response, ok: false, error: { code: 'METHOD_NOT_FOUND', message: `宿主未注册 ${payload.method}。` } }
      try {
        return { ...response, ...handle(payload.params) }
      } catch {
        return { ...response, ok: false, error: { code: 'INTERNAL_ERROR', message: `宿主处理 ${payload.method} 时出错。` } }
      }
    },
  }
}
