import { isRecord } from '../validation.js'
import { JSAPI_ERROR_CODES, JSAPI_VERSION } from './types.js'
import type {
  StarwardJsapiError, StarwardJsapiManifest, StarwardJsapiRequestPayload, StarwardJsapiResponse,
  StarwardUiRequestExitHostResult,
} from './types.js'

const methodPattern = /^[a-z][a-z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/
const errorCodes = new Set<string>(JSAPI_ERROR_CODES)

export function isJsapiMethodName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 80 && methodPattern.test(value)
}

export function isJsapiRequestId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 100
}

export function isJsapiManifest(value: unknown): value is StarwardJsapiManifest {
  return isRecord(value) && value.version === JSAPI_VERSION && Array.isArray(value.methods)
    && Array.from(value.methods).every(isJsapiMethodName)
}

export function isJsapiRequestPayload(value: unknown): value is StarwardJsapiRequestPayload {
  return isRecord(value) && isJsapiMethodName(value.method)
    && (value.params === undefined || isRecord(value.params))
}

export function isJsapiResponse(value: unknown): value is StarwardJsapiResponse {
  if (!isRecord(value) || value.type !== 'host:jsapiResponse' || !isJsapiRequestId(value.requestId)
    || (value.data !== undefined && !isRecord(value.data))) return false
  if (value.ok === true) return !Object.hasOwn(value, 'error')
  return value.ok === false && isJsapiError(value.error)
}

function isJsapiError(value: unknown): value is StarwardJsapiError {
  return isRecord(value) && typeof value.code === 'string' && errorCodes.has(value.code) && typeof value.message === 'string'
}

export function isEmptyJsapiParams(value: unknown): value is Record<string, never> | undefined {
  return value === undefined || (isRecord(value) && Reflect.ownKeys(value).length === 0)
}

export function isUiRequestExitHostResult(value: unknown): value is StarwardUiRequestExitHostResult {
  return isRecord(value) && (value.outcome === 'confirm_shown' || value.outcome === 'closed')
}
