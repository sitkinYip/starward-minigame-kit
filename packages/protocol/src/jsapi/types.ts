export const JSAPI_VERSION = 1
export const JSAPI_METHODS = { UI_REQUEST_EXIT: 'ui.requestExit' } as const

export type StarwardJsapiManifest = { version: typeof JSAPI_VERSION; methods: string[] }

export const JSAPI_ERROR_CODES = [
  'METHOD_NOT_FOUND', 'INVALID_PARAMS', 'NOT_READY', 'DISALLOWED', 'INTERNAL_ERROR',
  'UNSUPPORTED_JSAPI', 'JSAPI_TIMEOUT', 'SESSION_CHANGED', 'INVALID_RESPONSE',
] as const

export type StarwardJsapiErrorCode = typeof JSAPI_ERROR_CODES[number]
export type StarwardJsapiError = { code: StarwardJsapiErrorCode; message: string }
export type StarwardJsapiRequestPayload = { method: string; params?: Record<string, unknown> }
export type StarwardJsapiRequest = { type: 'game:jsapi'; requestId: string; payload: StarwardJsapiRequestPayload }
export type StarwardJsapiResponse = { type: 'host:jsapiResponse'; requestId: string; data?: Record<string, unknown> } & (
  | { ok: true; error?: never }
  | { ok: false; error: StarwardJsapiError }
)

export type StarwardUiRequestExitHostResult = { outcome: 'confirm_shown' | 'closed' }
export type StarwardUiRequestExitResult = { outcome: StarwardUiRequestExitHostResult['outcome'] | 'delegated' }

export type StarwardJsapiMethodMap = {
  [JSAPI_METHODS.UI_REQUEST_EXIT]: { params?: Record<string, never>; result: StarwardUiRequestExitResult }
}
export type StarwardJsapiMethod = keyof StarwardJsapiMethodMap
