import { computeRemainingCooldownMs, isRecord } from '@starward/minigame-protocol'
import type {
  StarwardContextUpdate, StarwardGameCapabilities, StarwardHostContext, StarwardHostRules,
  StarwardHostState, StarwardJudgeMode, StarwardMode, StarwardSubmitAck, StarwardSubmitPayload, StarwardTheme,
} from '@starward/minigame-protocol'

export { createSimulationJsapi } from './jsapi/host.js'

type Penalty = 'none' | 'cooldown' | 'lock'
export type SimulationSettings = Required<Omit<StarwardContextUpdate, 'safeArea'>> & {
  penalty: Penalty
  judgeMode: StarwardJudgeMode
  minScore: number
  answer: string
}

export const defaultSimulationSettings: SimulationSettings = {
  theme: 'dark', muted: false, reducedMotion: false, mode: 'play', config: {},
  penalty: 'none', judgeMode: 'result', minScore: 300, answer: 'STAR-PULSE-V1',
}

export function createSimulation() {
  let settings = { ...defaultSimulationSettings, config: {} }
  let state: StarwardHostState
  let completed: boolean

  function reset() {
    state = { wrongCount: 0, cooldownUntil: null, locked: false, serverTime: new Date().toISOString() }
    completed = false
    return state
  }

  function contextUpdate(): Required<Omit<StarwardContextUpdate, 'safeArea'>> {
    const { theme, muted, reducedMotion, mode, config } = settings
    return { theme, muted, reducedMotion, mode, config }
  }

  function getState(now = Date.now()): StarwardHostState {
    const remaining = computeRemainingCooldownMs(state.cooldownUntil, 0, now)
    return { ...state, cooldownUntil: remaining ? state.cooldownUntil : null, serverTime: new Date(now).toISOString() }
  }

  function context(sessionId: string): StarwardHostContext {
    const rules: StarwardHostRules = { hasPenalty: settings.penalty !== 'none', judgeMode: settings.judgeMode }
    if (settings.judgeMode === 'score') rules.minScore = settings.minScore
    return {
      protocolVersion: 1, sessionId, ...contextUpdate(), rules, state: getState(),
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    }
  }

  function submit(payload: StarwardSubmitPayload, capabilities: StarwardGameCapabilities, closeOnCorrect: boolean): StarwardSubmitAck {
    const now = Date.now()
    state = getState(now)
    if (completed) return { ...state, result: 'already_completed', hostWillClose: closeOnCorrect }
    if (state.locked) return { ...state, result: 'rejected', reason: 'LOCKED', hostWillClose: false }
    if (state.cooldownUntil) return { ...state, result: 'rejected', reason: 'COOLING_DOWN', hostWillClose: false }

    const correct = settings.judgeMode === 'score' ? (payload.score ?? -Infinity) >= settings.minScore
      : settings.judgeMode === 'answer' ? payload.answer === settings.answer : payload.outcome === 'passed'
    if (correct) {
      completed = true
      return { ...state, result: 'correct', hostWillClose: closeOnCorrect }
    }

    state.wrongCount += 1
    if (settings.penalty === 'lock') state.locked = state.wrongCount >= 2
    if (settings.penalty === 'cooldown') state.cooldownUntil = new Date(now + 10_000).toISOString()
    return { ...state, result: 'incorrect', hostWillClose: Boolean(state.cooldownUntil && !capabilities.inGameCooldown) }
  }

  reset()
  return {
    context, getState, reset, submit,
    getMode: () => settings.mode,
    configure(next: SimulationSettings) { settings = next; return contextUpdate() },
  }
}

export const simulationSettingsHtml = `
  <div class="starward-options">
    <label>主题<select name="theme"><option value="dark">深色</option><option value="light">浅色</option></select></label>
    <label>模式<select name="mode"><option value="play">游玩</option><option value="replay">重玩</option><option value="preview">预览</option></select></label>
    <label class="starward-check"><input type="checkbox" name="muted"> 静音</label>
    <label class="starward-check"><input type="checkbox" name="reducedMotion"> 减少动画</label>
    <label>惩罚<select name="penalty"><option value="none">无惩罚</option><option value="cooldown">失败冷却 10 秒</option><option value="lock">错 2 次锁定</option></select></label>
    <label>判题<select name="judge"><option value="result">游戏结果</option><option value="score">分数</option><option value="answer">答案</option></select></label>
    <label data-score hidden>及格分<input name="minScore" type="number" step="any" value="300"></label>
    <label data-answer hidden>标准答案<input name="answer" value="STAR-PULSE-V1"></label>
  </div>
  <label class="starward-config">游戏配置（JSON）<textarea name="config" rows="2" spellcheck="false">{}</textarea></label>
  <button type="submit">应用配置</button>
  <output data-config-error role="status"></output>
`

export function bindSimulationSettings(form: HTMLFormElement, onChange: (settings: SimulationSettings) => void): void {
  const field = <T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(name: string) => form.elements.namedItem(name) as T
  const judge = field<HTMLSelectElement>('judge')
  const configError = form.querySelector<HTMLOutputElement>('[data-config-error]')!
  let config: Record<string, unknown> = {}

  const update = () => {
    form.querySelector<HTMLElement>('[data-score]')!.hidden = judge.value !== 'score'
    form.querySelector<HTMLElement>('[data-answer]')!.hidden = judge.value !== 'answer'
    const minScore = field<HTMLInputElement>('minScore').valueAsNumber
    if (judge.value === 'score' && !Number.isFinite(minScore)) {
      configError.value = '请输入有效的及格分。'
      return
    }
    configError.value = ''
    onChange({
      theme: field('theme').value as StarwardTheme, mode: field('mode').value as StarwardMode,
      muted: field<HTMLInputElement>('muted').checked, reducedMotion: field<HTMLInputElement>('reducedMotion').checked,
      penalty: field('penalty').value as Penalty, judgeMode: judge.value as StarwardJudgeMode,
      minScore: Number.isFinite(minScore) ? minScore : defaultSimulationSettings.minScore, answer: field('answer').value, config,
    })
  }
  form.addEventListener('change', (event) => {
    if (event.target !== field('config')) update()
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    let parsed: unknown
    try { parsed = JSON.parse(field('config').value) } catch { /* 统一提示配置格式问题。 */ }
    if (!isRecord(parsed)) {
      configError.value = '游戏配置须为有效的 JSON 对象。'
      return
    }
    config = parsed
    update()
  })
  update()
}
