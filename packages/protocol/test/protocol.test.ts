import { describe, expect, it } from 'vitest'
import {
  computeRemainingCooldownMs, computeServerTimeOffsetMs, isValidGameSlug, parseBootMessage, parseConnectMessage,
  parseGameMessage, parseHostMessage,
} from '../src/index.js'

const state = { wrongCount: 1, cooldownUntil: null, locked: false, serverTime: '2026-04-12T08:00:00.000Z' }
const context = {
  protocolVersion: 1, sessionId: 'session-a', mode: 'play', theme: 'dark', muted: false, reducedMotion: false,
  config: { targetScore: 300 }, rules: { hasPenalty: true, judgeMode: 'score', minScore: 300 }, state,
  safeArea: { top: 16, right: 0, bottom: 24, left: 0 },
}

describe('协议消息', () => {
  it('只接受匹配版本且带有会话标识的握手', () => {
    expect(parseBootMessage({ type: 'starward:boot', protocolVersion: 1 })).toBeTruthy()
    expect(parseBootMessage({ type: 'starward:boot', protocolVersion: '1' })).toBeNull()
    expect(parseConnectMessage({ type: 'starward:connect', protocolVersion: 1, sessionId: 'a' })).toBeTruthy()
    expect(parseConnectMessage({ type: 'starward:connect', protocolVersion: 1, sessionId: ' ' })).toBeNull()
  })

  it('接受所有宿主消息和两类响应', () => {
    const messages = [
      { type: 'host:init', payload: context },
      { type: 'host:contextUpdate', payload: { theme: 'light', config: {}, mode: 'preview' } },
      { type: 'host:stateUpdate', payload: state },
      { type: 'host:response', requestId: 'q1', ok: true, data: { ...state, result: 'incorrect', hostWillClose: false } },
      { type: 'host:response', requestId: 'q2', ok: false, error: { code: 'TIMEOUT', message: '响应超时' } },
      { type: 'host:response', requestId: 'q3', ok: false },
    ]
    for (const message of messages) expect(parseHostMessage(message)).toEqual(message)
  })

  it.each([
    null, [], { type: 'other' },
    { type: 'host:init', payload: { ...context, protocolVersion: 2 } },
    { type: 'host:init', payload: { ...context, safeArea: { ...context.safeArea, top: -1 } } },
    { type: 'host:init', payload: { ...context, rules: { ...context.rules, minScore: Infinity } } },
    { type: 'host:contextUpdate', payload: { rules: {} } },
    { type: 'host:contextUpdate', payload: { config: [] } },
    { type: 'host:stateUpdate', payload: { ...state, wrongCount: 1.5 } },
    { type: 'host:stateUpdate', payload: { ...state, cooldownUntil: '2026-02-30T00:00:00Z' } },
    { type: 'host:response', requestId: 'q', ok: true, data: { ...state, result: 'unknown' } },
    { type: 'host:response', requestId: 'q', ok: false, error: { message: '未知错误' } },
  ].map((message) => [message] as const))('拒绝非法宿主消息 %#', (message) => expect(parseHostMessage(message)).toBeNull())

  it('接受所有游戏消息', () => {
    const messages = [
      { type: 'game:ready', payload: { capabilities: { inGameCooldown: true, inGameRetry: false, customExit: false } } },
      { type: 'game:submit', requestId: 'q', payload: { outcome: 'passed', score: 0, answer: '答复', durationMs: 0, stats: { hits: 8, mark: 'A' } } },
      { type: 'game:event', payload: { name: 'tick', payload: { count: 1 } } },
      { type: 'game:exit', payload: { reason: 'user_cancel' } },
    ]
    for (const message of messages) expect(parseGameMessage(message)).toEqual(message)
  })

  it.each([
    { type: 'game:ready', payload: { capabilities: { inGameCooldown: true } } },
    { type: 'game:submit', requestId: '', payload: { outcome: 'passed' } },
    { type: 'game:submit', requestId: 'q', payload: { outcome: 'failed', score: NaN } },
    { type: 'game:submit', requestId: 'q', payload: { outcome: 'failed', durationMs: -1 } },
    { type: 'game:submit', requestId: 'q', payload: { outcome: 'failed', stats: { won: false } } },
    { type: 'game:event', payload: { name: 'event', payload: new Map() } },
    { type: 'game:exit', payload: { reason: 'failed' } },
  ])('拒绝非法游戏消息 %#', (message) => expect(parseGameMessage(message)).toBeNull())
})

describe('标识与校时', () => {
  it.each(['aa', 'a1', '0-', 'x'.repeat(48)])('接受标识 %s', (slug) => expect(isValidGameSlug(slug)).toBe(true))
  it.each(['', 'x', '-abc', 'A1', 'a_b', '中文', 'aa\n', 'a'.repeat(49)])('拦截标识 %j', (slug) => expect(isValidGameSlug(slug)).toBe(false))

  it('支持双向时差并裁剪已过期的冷却', () => {
    const now = Date.parse('2026-04-12T08:00:00Z')
    const offset = computeServerTimeOffsetMs('2026-04-12T16:00:05+08:00', now)
    expect(offset).toBe(5000)
    expect(computeServerTimeOffsetMs(state.serverTime, now + 5000)).toBe(-5000)
    expect(computeRemainingCooldownMs('2026-04-12T08:00:10Z', offset, now + 1000)).toBe(4000)
    expect(computeRemainingCooldownMs('2026-04-12T08:00:10Z', offset, now + 6000)).toBe(0)
    expect(computeRemainingCooldownMs(null, offset, now)).toBe(0)
    expect(computeRemainingCooldownMs('坏时间', offset, now)).toBe(0)
    expect(computeServerTimeOffsetMs('2026-02-30T00:00:00Z', now)).toBe(0)
  })
})
