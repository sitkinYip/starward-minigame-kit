import { isJsapiManifest, isJsapiRequestId, isJsapiRequestPayload, isJsapiResponse } from './jsapi/index.js'
import type { StarwardJsapiManifest, StarwardJsapiRequest, StarwardJsapiResponse } from './jsapi/index.js'
import { isRecord } from './validation.js'

export * from './jsapi/index.js'
export { isRecord } from './validation.js'

export const PROTOCOL_VERSION = 1
export const BOOT_MESSAGE_TYPE = 'starward:boot'
export const CONNECT_MESSAGE_TYPE = 'starward:connect'

export type StarwardMode = 'play' | 'replay' | 'preview'
export type StarwardTheme = 'light' | 'dark'
export type StarwardJudgeMode = 'result' | 'score' | 'answer'
export type StarwardSafeArea = { top: number; right: number; bottom: number; left: number }
export type StarwardGameCapabilities = { inGameCooldown?: boolean; inGameRetry?: boolean; customExit?: boolean }
type StarwardReadyCapabilities = Required<Pick<StarwardGameCapabilities, 'inGameCooldown' | 'inGameRetry'>> & Pick<StarwardGameCapabilities, 'customExit'>
export type StarwardHostRules = { hasPenalty: boolean; judgeMode: StarwardJudgeMode; minScore?: number }
export type StarwardHostState = { wrongCount: number; cooldownUntil: string | null; locked: boolean; serverTime: string }
export type StarwardHostContext = {
  protocolVersion: 1
  sessionId: string
  mode: StarwardMode
  theme: StarwardTheme
  muted: boolean
  reducedMotion: boolean
  safeArea: StarwardSafeArea
  config: Record<string, unknown>
  rules: StarwardHostRules
  state: StarwardHostState
  jsapi?: StarwardJsapiManifest
}
export type StarwardContextUpdate = Partial<Pick<StarwardHostContext, 'theme' | 'muted' | 'reducedMotion' | 'safeArea' | 'mode' | 'config'>>
export type StarwardBootMessage = { type: typeof BOOT_MESSAGE_TYPE; protocolVersion: 1 }
export type StarwardConnectMessage = { type: typeof CONNECT_MESSAGE_TYPE; protocolVersion: 1; sessionId: string }
export type StarwardSubmitPayload = {
  outcome: 'passed' | 'failed'
  score?: number
  answer?: string
  summary?: string
  durationMs?: number
  stats?: Record<string, number | string>
}
export type StarwardSubmitAck = StarwardHostState & {
  result: 'correct' | 'incorrect' | 'already_completed' | 'rejected'
  reason?: string
  hostWillClose: boolean
}
export type HostToGameMessage =
  | { type: 'host:init'; payload: StarwardHostContext }
  | { type: 'host:contextUpdate'; payload: StarwardContextUpdate }
  | { type: 'host:stateUpdate'; payload: StarwardHostState }
  | { type: 'host:response'; requestId: string; ok: boolean; data?: StarwardSubmitAck; error?: { code: string; message: string } }
  | StarwardJsapiResponse
export type StarwardExitReason = 'user_cancel' | 'completed' | 'error'
export type GameToHostMessage =
  | { type: 'game:ready'; payload: { capabilities: StarwardReadyCapabilities } }
  | { type: 'game:submit'; requestId: string; payload: StarwardSubmitPayload }
  | { type: 'game:exit'; payload: { reason?: StarwardExitReason; message?: string } }
  | { type: 'game:event'; payload: { name: string; payload?: Record<string, unknown> } }
  | StarwardJsapiRequest
export type StarwardGameManifest = {
  schemaVersion: 1
  slug: string
  versionHash: string
  entry: 'index.html'
  protocolVersion: 1
  fileCount: number
  totalBytes: number
  createdAt: string
  publicUrl: string
  manifestUrl: string
  files: Array<{ path: string; size: number; contentType: string; sha256: string }>
}

type Guard = (value: unknown) => boolean
const isString = (value: unknown): value is string => typeof value === 'string'
const isIdentifier = (value: unknown): value is string => isString(value) && value.trim().length > 0
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isNonnegative = (value: unknown): value is number => isNumber(value) && value >= 0
const oneOf = (value: unknown, ...choices: string[]) => isString(value) && choices.includes(value)
const optional = (value: unknown, guard: Guard) => value === undefined || guard(value)

function isTimestamp(value: unknown): value is string {
  return isString(value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(`${value.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) === value.slice(0, 10)
}

const contextFields = {
  mode: (value: unknown) => oneOf(value, 'play', 'replay', 'preview'),
  theme: (value: unknown) => oneOf(value, 'light', 'dark'),
  muted: isBoolean,
  reducedMotion: isBoolean,
  safeArea: (value: unknown) => isRecord(value) && ['top', 'right', 'bottom', 'left'].every((side) => isNonnegative(value[side])),
  config: isRecord,
} satisfies Record<keyof StarwardContextUpdate, Guard>

function isContextUpdate(value: unknown): value is StarwardContextUpdate {
  return isRecord(value) && Object.entries(value).every(([key, item]) =>
    Object.hasOwn(contextFields, key) && contextFields[key as keyof typeof contextFields](item))
}

function isHostState(value: unknown): value is StarwardHostState {
  return isRecord(value) && isNonnegative(value.wrongCount) && Number.isSafeInteger(value.wrongCount)
    && (value.cooldownUntil === null || isTimestamp(value.cooldownUntil)) && isBoolean(value.locked) && isTimestamp(value.serverTime)
}

function isHostContext(value: unknown): value is StarwardHostContext {
  if (!isRecord(value) || value.protocolVersion !== PROTOCOL_VERSION || !isIdentifier(value.sessionId)) return false
  const { rules, state } = value
  return Object.entries(contextFields).every(([key, guard]) => guard(value[key])) && isHostState(state)
    && isRecord(rules) && isBoolean(rules.hasPenalty) && oneOf(rules.judgeMode, 'result', 'score', 'answer')
    && optional(rules.minScore, isNumber) && optional(value.jsapi, isJsapiManifest)
}

function isSubmitAck(value: unknown): value is StarwardSubmitAck {
  return isRecord(value) && oneOf(value.result, 'correct', 'incorrect', 'already_completed', 'rejected')
    && optional(value.reason, isString) && isBoolean(value.hostWillClose) && isHostState(value)
}

export function isSubmitPayload(value: unknown): value is StarwardSubmitPayload {
  return isRecord(value) && oneOf(value.outcome, 'passed', 'failed')
    && optional(value.score, isNumber) && optional(value.answer, isString) && optional(value.summary, isString)
    && optional(value.durationMs, isNonnegative)
    && optional(value.stats, (stats) => isRecord(stats) && Object.values(stats).every((item) => isNumber(item) || isString(item)))
}

export function parseBootMessage(raw: unknown): StarwardBootMessage | null {
  return isRecord(raw) && raw.type === BOOT_MESSAGE_TYPE && raw.protocolVersion === PROTOCOL_VERSION
    ? { type: BOOT_MESSAGE_TYPE, protocolVersion: PROTOCOL_VERSION } : null
}

export function parseConnectMessage(raw: unknown): StarwardConnectMessage | null {
  return isRecord(raw) && raw.type === CONNECT_MESSAGE_TYPE && raw.protocolVersion === PROTOCOL_VERSION && isIdentifier(raw.sessionId)
    ? { type: CONNECT_MESSAGE_TYPE, protocolVersion: PROTOCOL_VERSION, sessionId: raw.sessionId } : null
}

export function parseHostMessage(raw: unknown): HostToGameMessage | null {
  if (!isRecord(raw)) return null
  const { payload, requestId, data, error } = raw
  switch (raw.type) {
    case 'host:init': return isHostContext(payload) ? { type: raw.type, payload } : null
    case 'host:contextUpdate': return isContextUpdate(payload) ? { type: raw.type, payload } : null
    case 'host:stateUpdate': return isHostState(payload) ? { type: raw.type, payload } : null
    case 'host:jsapiResponse': return isJsapiResponse(raw) ? raw : null
    case 'host:response': {
      if (!isIdentifier(requestId) || !isBoolean(raw.ok)) return null
      const message: Extract<HostToGameMessage, { type: 'host:response' }> = { type: raw.type, requestId, ok: raw.ok }
      if (data !== undefined) {
        if (!isSubmitAck(data)) return null
        message.data = data
      }
      if (error !== undefined) {
        if (!isRecord(error) || !isIdentifier(error.code) || !isString(error.message)) return null
        message.error = { code: error.code, message: error.message }
      }
      return message
    }
    default: return null
  }
}

export function parseGameMessage(raw: unknown): GameToHostMessage | null {
  if (!isRecord(raw) || !isRecord(raw.payload)) return null
  const { payload, requestId } = raw
  switch (raw.type) {
    case 'game:ready': {
      const { capabilities } = payload
      if (!isRecord(capabilities) || !isBoolean(capabilities.inGameCooldown) || !isBoolean(capabilities.inGameRetry)
        || (Object.hasOwn(capabilities, 'customExit') && !isBoolean(capabilities.customExit))) return null
      return { type: raw.type, payload: { capabilities: {
        inGameCooldown: capabilities.inGameCooldown, inGameRetry: capabilities.inGameRetry, customExit: capabilities.customExit === true,
      } } }
    }
    case 'game:jsapi': return isJsapiRequestId(requestId) && isJsapiRequestPayload(payload) ? { type: raw.type, requestId, payload } : null
    case 'game:submit': return isIdentifier(requestId) && isSubmitPayload(payload) ? { type: raw.type, requestId, payload } : null
    case 'game:exit':
      return optional(payload.reason, (value) => oneOf(value, 'user_cancel', 'completed', 'error')) && optional(payload.message, isString)
        ? { type: raw.type, payload: payload as Extract<GameToHostMessage, { type: 'game:exit' }>['payload'] } : null
    case 'game:event':
      return isIdentifier(payload.name) && (payload.payload === undefined || isRecord(payload.payload))
        ? { type: raw.type, payload: { name: payload.name, payload: payload.payload } } : null
    default: return null
  }
}

export function computeServerTimeOffsetMs(serverTimeIso: string, localNowMs = Date.now()): number {
  return isTimestamp(serverTimeIso) && Number.isFinite(localNowMs) ? Date.parse(serverTimeIso) - localNowMs : 0
}

export function computeRemainingCooldownMs(cooldownUntilIso: string | null, serverTimeOffsetMs = 0, localNowMs = Date.now()): number {
  if (!isTimestamp(cooldownUntilIso) || !Number.isFinite(localNowMs) || !Number.isFinite(serverTimeOffsetMs)) return 0
  return Math.max(0, Date.parse(cooldownUntilIso) - localNowMs - serverTimeOffsetMs)
}

export function isValidGameSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,47}$/.test(slug)
}
